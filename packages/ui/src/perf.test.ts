import test from 'node:test'
import assert from 'node:assert/strict'
import { shouldUseSvgRefraction } from './perf.js'

const desktopChrome = {
  userAgent:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
  brands: ['Chromium', 'Google Chrome'],
  svgCapable: true,
  reducedMotion: false,
}

test('桌面 Chromium 且支持 SVG 滤镜时启用折射', () => {
  assert.equal(shouldUseSvgRefraction(desktopChrome), true)
})

test('Android WebView 一律走轻量 CSS 回退', () => {
  assert.equal(
    shouldUseSvgRefraction({
      ...desktopChrome,
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; emulator) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144 Mobile Safari/537.36',
    }),
    false,
  )
})

test('减少动态效果时不生成逐像素位移图', () => {
  assert.equal(shouldUseSvgRefraction({ ...desktopChrome, reducedMotion: true }), false)
})

test('非 Chromium 或不支持 SVG 滤镜时不启用折射', () => {
  assert.equal(
    shouldUseSvgRefraction({ ...desktopChrome, brands: ['Firefox'], userAgent: 'Firefox/144' }),
    false,
  )
  assert.equal(shouldUseSvgRefraction({ ...desktopChrome, svgCapable: false }), false)
})
