import type { Product } from './types'

/**
 * Catalog reads.
 *
 * The tables are world-readable (RLS `using (true)`), so the storefront can
 * fetch them from a server component without a session. Writes are admin-only
 * and live in `lib/catalog-admin.ts`.
 */

export interface DbProduct {
  id: string
  slug: string
  brand: string
  title: string
  description: string | null
  price: number
  mrp: number
  image: string | null
  sizes: string[]
  stock: number
  badge: string | null
  is_featured: boolean
  is_active: boolean
  position: number
  created_at: string
  updated_at: string
  /** Present only when the query embeds them — see PRODUCT_SELECT. */
  product_categories?: { categories: { slug: string } | null }[]
  /** Present only when the query embeds it — see PRODUCT_SELECT_WITH_SIZE_STOCK. */
  product_size_stock?: { size: string; stock: number }[]
}

export interface DbCategory {
  id: string
  slug: string
  name: string
  image: string | null
  position: number
  is_active: boolean
}

/** Maps a row to the shape the existing product components already expect. */
export function toProduct(row: DbProduct): Product {
  const price = Number(row.price)
  const mrp = Number(row.mrp)
  return {
    id: row.slug, // slug is the public identifier — it's what /product/[slug] uses
    brand: row.brand,
    title: row.title,
    price,
    mrp,
    discount: mrp > price ? Math.round(((mrp - price) / mrp) * 100) : 0,
    image: row.image ?? '',
    badge: (row.badge as Product['badge']) ?? null,
    sizes: row.sizes.map(Number).filter((n) => !Number.isNaN(n)),
    isNew: row.badge === 'NEW',
    stock: row.stock,
    categories: (row.product_categories ?? [])
      .map((pc) => pc.categories?.slug)
      .filter((s): s is string => Boolean(s)),
    sizeStock: row.product_size_stock
      ? Object.fromEntries(row.product_size_stock.map((r) => [Number(r.size), r.stock]))
      : undefined,
  }
}

/**
 * Every listing query embeds categories so the filter sidebar can offer real
 * category facets without a second round trip. PostgREST resolves the embed
 * through the product_categories join table's declared foreign keys.
 */
const PRODUCT_SELECT = '*,product_categories(categories(slug))'

/**
 * The single-product page, and any listing with a size filter, additionally
 * need per-size stock — the single-product page to grey out sold-out sizes in
 * the picker, a filtered listing so selecting a size doesn't surface a product
 * that's actually sold out in exactly that size. Most listings don't filter
 * (home rails, related products, wishlist, cart upsell), so this stays opt-in
 * rather than costing every grid an embed it would throw away.
 */
const PRODUCT_SELECT_WITH_SIZE_STOCK = `${PRODUCT_SELECT},product_size_stock(size,stock)`

const REST = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1`
const KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ''

/**
 * Plain fetch rather than supabase-js so Next can cache and revalidate it.
 * Catalog pages stay static between refreshes. Admin edits purge them at once
 * through /api/revalidate, and orders refresh the pages of the products they
 * touch (lib/server/stock.ts), so the timer is only a safety net. It is long
 * on purpose: on Cloudflare every regeneration is a KV write, and the free
 * plan allows 1,000 writes a day — a 60s timer would use that up in minutes.
 */
export const CATALOG_REVALIDATE_SECONDS = 24 * 60 * 60

export async function rest<T>(path: string, revalidate = CATALOG_REVALIDATE_SECONDS): Promise<T[]> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !KEY) return []
  try {
    const res = await fetch(`${REST}/${path}`, {
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
      next: { revalidate, tags: ['catalog'] },
    })
    if (!res.ok) {
      console.error('[catalog]', path, res.status, await res.text())
      return []
    }
    return (await res.json()) as T[]
  } catch (e) {
    console.error('[catalog] fetch failed', e)
    return []
  }
}

export async function getProducts(opts: { withSizeStock?: boolean } = {}): Promise<Product[]> {
  const select = opts.withSizeStock ? PRODUCT_SELECT_WITH_SIZE_STOCK : PRODUCT_SELECT
  const rows = await rest<DbProduct>(`products?select=${select}&is_active=eq.true&order=position.asc`)
  return rows.map(toProduct)
}

export async function getFeaturedProducts(): Promise<Product[]> {
  const rows = await rest<DbProduct>(
    `products?select=${PRODUCT_SELECT}&is_active=eq.true&is_featured=eq.true&order=position.asc`,
  )
  return rows.map(toProduct)
}

export async function getProductBySlug(slug: string): Promise<Product | null> {
  const rows = await rest<DbProduct>(
    `products?select=${PRODUCT_SELECT_WITH_SIZE_STOCK}&slug=eq.${encodeURIComponent(slug)}&limit=1`,
  )
  return rows[0] ? toProduct(rows[0]) : null
}

export async function getCategories(): Promise<DbCategory[]> {
  return rest<DbCategory>('categories?is_active=eq.true&order=position.asc')
}

/**
 * Products in one category, resolved through the join table.
 *
 * Two round trips on purpose: PostgREST has no inline subquery, so the category
 * id has to be resolved before the join can be filtered. A previous version
 * tried `category_id=in.(select id from …)` first and fell back to this — that
 * attempt could never succeed and 400'd on every category page load.
 */
export async function getProductsByCategory(
  slug: string,
  opts: { withSizeStock?: boolean } = {},
): Promise<Product[]> {
  const select = opts.withSizeStock ? PRODUCT_SELECT_WITH_SIZE_STOCK : PRODUCT_SELECT
  const cats = await rest<DbCategory>(`categories?slug=eq.${encodeURIComponent(slug)}&limit=1`)
  if (!cats[0]) return []
  const links = await rest<{ products: DbProduct }>(
    `product_categories?select=products(${select})&category_id=eq.${cats[0].id}`,
  )
  return links
    .map((l) => l.products)
    .filter((p) => p?.is_active)
    .map(toProduct)
}

/** Deepest discounts, for the sale rail. */
export async function getSaleProducts(minDiscount = 29): Promise<Product[]> {
  const all = await getProducts()
  return all.filter((p) => p.discount >= minDiscount)
}

export interface MediaSlide {
  type: 'IMAGE' | 'YOUTUBE'
  url: string
  /** For YouTube slides this is the poster image used by the lite facade. */
  poster: string | null
}

/** Gallery slides for a product, ordered. Falls back to the main image. */
export async function getProductGallery(slug: string): Promise<MediaSlide[]> {
  const products = await rest<{ id: string; image: string | null }>(
    `products?slug=eq.${encodeURIComponent(slug)}&select=id,image&limit=1`,
  )
  const product = products[0]
  if (!product) return []

  const rows = await rest<{ type: string; url: string; alt: string | null }>(
    `product_media?product_id=eq.${product.id}&order=position.asc`,
  )

  if (!rows.length) {
    return product.image ? [{ type: 'IMAGE', url: product.image, poster: null }] : []
  }

  return rows.map((r) => ({
    type: r.type === 'YOUTUBE' ? 'YOUTUBE' : 'IMAGE',
    url: r.url,
    poster: r.type === 'YOUTUBE' ? r.alt : null,
  }))
}
