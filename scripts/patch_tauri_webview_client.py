#!/usr/bin/env python3
"""把 Fenestra 的 WebView 调试兜底幂等注入 Tauri 生成文件。

Tauri 生成的 RustWebViewClient.kt 被 .gitignore 排除，直接编辑会在重新生成后丢失。
本脚本由 Gradle preBuild 调用，重新生成后也会自动补回补丁。

用法：
  python3 patch_tauri_webview_client.py <RustWebViewClient.kt>
"""

from pathlib import Path
import sys

MARKER = "FENESTRA_RENDERER_GONE_PATCH"
CLASS_MARKER = "class RustWebViewClient"
TAIL_MARKER = "\n}\n\n/**"
IMPORT_MARKER = "import android.graphics.Bitmap"

SNIPPET = """
  /**
   * FENESTRA_RENDERER_GONE_PATCH
   * 软件渲染 / 无 GPU 环境下，Chromium 渲染进程可能异常退出。
   * 默认 WebViewClient 会把渲染进程崩溃升级成宿主 SIGTRAP；
   * 这里接管一次：先 reload，再失败则显示可诊断的兜底页。
   */
  private var fenestraRendererRestarts = 0

  override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
    fenestraRendererRestarts += 1
    val didCrash = if (android.os.Build.VERSION.SDK_INT >= 26) detail?.didCrash() else null
    val target = view ?: return true
    val failedUrl = target.url ?: "about:blank"
    val safeUrl = failedUrl.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    android.util.Log.w(
      "FenestraWebView",
      "renderer gone: restart=$fenestraRendererRestarts didCrash=$didCrash url=$failedUrl",
    )
    // 渲染进程已死时 reload() 往往无效，直接切到不依赖原 IPC 通道的原生 HTML 兜底页。
    Handler(Looper.getMainLooper()).postDelayed({
      target.loadDataWithBaseURL(
        null,
        "<html><body style='background:#0b0b0f;color:#eee;font-family:system-ui;padding:32px'>" +
          "<h2>渲染进程异常</h2><p>Fenestra 已接管崩溃，宿主没有被拖垮。</p>" +
          "<p>失败地址：<code>$safeUrl</code></p>" +
          "<p>请确认 WebView 版本，或改用启用硬件加速的设备后重试。</p>" +
          "</body></html>",
        "text/html",
        "UTF-8",
        null,
      )
    }, 600)
    return true
  }
"""


def main() -> int:
    if len(sys.argv) != 2:
        print("用法: patch_tauri_webview_client.py <RustWebViewClient.kt>", file=sys.stderr)
        return 64

    target = Path(sys.argv[1])
    if not target.exists():
        print(f"目标文件不存在: {target}", file=sys.stderr)
        return 2

    text = target.read_text(encoding="utf-8")
    if MARKER in text:
        print(f"已注入，跳过: {target}")
        return 0
    if CLASS_MARKER not in text:
        print(f"未找到 {CLASS_MARKER}: {target}", file=sys.stderr)
        return 3
    if TAIL_MARKER not in text:
        print(f"未找到类结尾锚点: {target}", file=sys.stderr)
        return 4

    if "import android.os.Handler" not in text:
        text = text.replace(IMPORT_MARKER, IMPORT_MARKER + "\nimport android.os.Handler\nimport android.os.Looper", 1)
    elif "import android.os.Looper" not in text:
        text = text.replace("import android.os.Handler", "import android.os.Handler\nimport android.os.Looper", 1)

    text = text.replace(TAIL_MARKER, SNIPPET + TAIL_MARKER, 1)
    target.write_text(text, encoding="utf-8")
    print(f"已注入 WebView 崩溃兜底: {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
