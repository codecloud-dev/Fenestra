package dev.codecloud.fenestra

import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import dev.codecloud.fenestra.BuildConfig

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  /**
   * 在无 GPU / SwiftShader 的 Android 模拟器里，WebView 硬件层会让 Chromium 渲染进程
   * 在 TCG 软件模拟下崩溃，并把整个宿主进程一起带崩（SIGTRAP）。
   *
   * WryActivity 提供了非生成代码可覆盖的钩子；这里只把 WebView 切到软件层渲染，
   * 不改 Tauri 生成文件，真机硬件加速路径不受影响。
   */
  override fun onWebViewCreate(webView: WebView) {
    webView.setLayerType(View.LAYER_TYPE_SOFTWARE, null)
    // 调试构建允许 Chrome DevTools 直接连上 WebView；正式包不打开。
    WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
  }
}
