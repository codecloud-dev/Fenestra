// IPC 客户端契约测试：前端只能向真闸门发命令、读回真快照，不构造本地权限。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  tauriInvoke,
  tauriGateBridge,
  gateSnapshot,
  gateConfirm,
  gateDeny,
  gateCheck,
  gateAudit,
  type PermView,
  type TauriInvoke,
} from './gate.ts'

function recorder(): { invoke: TauriInvoke; calls: Array<[string, unknown]> } {
  const calls: Array<[string, unknown]> = []
  const invoke: TauriInvoke = async (cmd, args) => {
    calls.push([cmd, args])
    if (cmd === 'gate_snapshot') {
      return [
        {
          plugin: 'consent.demo',
          permission: 'clipboard.read',
          sensitive: true,
          policy_allowed: true,
          confirmed: false,
          granted: false,
        } satisfies PermView,
      ]
    }
    if (cmd === 'gate_confirm' || cmd === 'gate_check') return true
    if (cmd === 'gate_deny' || cmd === 'gate_unconfirm') return true
    if (cmd === 'gate_audit') return ['consent.demo:clipboard.read -> Deny(ConsentRequired)']
    return undefined
  }
  return { invoke, calls }
}

test('浏览器预览态返回 null，不伪造 invoke 或权限数据', () => {
  assert.equal(tauriInvoke(), null)
})

test('gateSnapshot 原样返回闸门快照（含未授权状态）', async () => {
  const { invoke } = recorder()
  const views = await gateSnapshot(invoke)
  assert.equal(views.length, 1)
  assert.equal(views[0]!.plugin, 'consent.demo')
  assert.equal(views[0]!.granted, false, '未确认的隐私红线能力不得显示已授权')
  assert.equal(views[0]!.sensitive, true)
})

test('敏感能力授权 / 撤销 / 检查走真实 IPC 命令与参数', async () => {
  const { invoke, calls } = recorder()
  assert.equal(await gateConfirm(invoke, 'consent.demo', 'clipboard.read'), true)
  assert.equal(await gateDeny(invoke, 'consent.demo', 'clipboard.read'), true)
  assert.equal(await gateCheck(invoke, 'accelerate', 'net.dns'), true)
  assert.deepEqual(calls, [
    ['gate_confirm', { plugin: 'consent.demo', permission: 'clipboard.read' }],
    ['gate_deny', { plugin: 'consent.demo', permission: 'clipboard.read' }],
    ['gate_check', { plugin: 'accelerate', capability: 'net.dns' }],
  ])
})

test('GateBridge 把插件声明与卸载如实交给闸门', async () => {
  const { invoke, calls } = recorder()
  const bridge = tauriGateBridge(invoke)
  await bridge.declare('newtab', ['ui.newtab'])
  await bridge.revoke('newtab')
  assert.deepEqual(calls, [
    ['gate_declare', { plugin: 'newtab', permissions: ['ui.newtab'] }],
    ['gate_unload', { plugin: 'newtab' }],
  ])
})

test('gateAudit 暴露真实拒绝原因', async () => {
  const { invoke } = recorder()
  const audit = await gateAudit(invoke)
  assert.deepEqual(audit, ['consent.demo:clipboard.read -> Deny(ConsentRequired)'])
})
