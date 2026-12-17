export interface RefractionEnvironment {
  userAgent: string
  brands: readonly string[]
  svgCapable: boolean
  reducedMotion: boolean
}

/**
 * 液态玻璃的 SVG 位移图需要逐像素生成两张 PNG。
 * Android WebView 在无 GPU / 软件渲染路径上做这件事会拖慢主线程，
 * 甚至让 InputDispatcher 报 ANR；因此移动端统一走纯 CSS 玻璃回退。
 */
export function shouldUseSvgRefraction(env: RefractionEnvironment): boolean {
  if (env.reducedMotion) return false
  if (/Android/i.test(env.userAgent)) return false

  const chromium =
    env.brands.some((brand) => /Chromium/i.test(brand)) ||
    (/Chrome\/\d/.test(env.userAgent) && !/Firefox\//.test(env.userAgent))

  return chromium && env.svgCapable
}
