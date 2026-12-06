// 示例插件「替换默认新标签页 + 卸载恢复」的端到端生命周期测试。
// 断言点在 Cordis 可逆 provide：同名服务被覆盖后，卸载覆盖者应自动恢复原值。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from 'cordis'
import { PluginRuntime, type GateBridge } from '../src/index.ts'
import { newtabPlugin } from '../../plugins/newtab/src/index.ts'
import { exampleReplacePlugin } from '../../plugins/example-replace/src/index.ts'
import { acceleratePlugin } from '../../plugins/accelerate/src/index.ts'

const DEFAULT_TAB = {
  title: 'Fenestra',
  blocks: ['addressbar', 'top-sites', 'privacy-note'],
}
const REPLACEMENT_TAB = {
  title: 'My Start',
  blocks: ['greeting', 'custom-links'],
}

test('示例替换插件：覆盖默认新标签页，卸载后自动恢复默认', async () => {
  const runtime = new PluginRuntime()

  await runtime.install('newtab', newtabPlugin)
  assert.deepEqual(runtime.resolve('ui/newtab'), DEFAULT_TAB)

  await runtime.install('example-replace', exampleReplacePlugin)
  assert.deepEqual(runtime.resolve('ui/newtab'), REPLACEMENT_TAB)
  assert.deepEqual(runtime.ctx.get('ui/newtab'), DEFAULT_TAB, '默认插件的服务登记保持不变')
  assert.equal(runtime.get('example-replace')?.state, 'enabled')

  await runtime.unload('example-replace')
  assert.deepEqual(
    runtime.resolve('ui/newtab'),
    DEFAULT_TAB,
    '覆盖者的可逆登记被回滚，默认服务应自动恢复',
  )
  assert.equal(runtime.get('example-replace'), undefined)
  assert.deepEqual(runtime.auditLog.filter((e) => e.startsWith('cleanup:example-replace')), [
    'cleanup:example-replace:replace',
  ])
  assert.equal(runtime.get('newtab')?.state, 'enabled', '默认插件不受影响')
})

test('替换插件卸载不重启：再次启用仍可覆盖，再次卸载仍恢复', async () => {
  const runtime = new PluginRuntime()
  const ctxBefore = runtime.ctx
  await runtime.install('newtab', newtabPlugin)
  await runtime.install('example-replace', exampleReplacePlugin)
  await runtime.disable('example-replace')
  assert.deepEqual(runtime.resolve('ui/newtab'), DEFAULT_TAB)
  await runtime.enable('example-replace')
  assert.deepEqual(runtime.resolve('ui/newtab'), REPLACEMENT_TAB)
  assert.equal(runtime.ctx, ctxBefore, '整个装 / 卸 / 再启用过程不重建 Context')
})

test('运行时通过 GateBridge 如实上报声明与撤销，不自行放行', async () => {
  const calls: string[] = []
  const bridge: GateBridge = {
    declare: (plugin, permissions) => {
      calls.push(`declare:${plugin}:${permissions.join(',')}`)
    },
    revoke: (plugin) => {
      calls.push(`revoke:${plugin}`)
    },
  }
  const runtime = new PluginRuntime(new Context(), bridge)

  await runtime.install('newtab', newtabPlugin)
  await runtime.install('accelerate', acceleratePlugin)
  assert.deepEqual(calls, [
    'declare:newtab:ui.newtab',
    'declare:accelerate:net.dns,net.preconnect',
  ])
  assert.deepEqual(runtime.permissionsOf('newtab'), ['ui.newtab'])

  await runtime.unload('newtab')
  assert.deepEqual(calls[2], 'revoke:newtab')
  // 运行时自身不裁决：服务是否存在与闸门是否放行无关。
  assert.equal(runtime.ctx.get('newtab'), undefined)
})
