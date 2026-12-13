/**
 * 视频流切包 / SPS 解析自测（不需要手机、不需要 Electron）。
 *
 *   node test/protocol.test.mjs
 *
 * 覆盖：
 * 1. 4 字节 codec id + 会话包（宽高）
 * 2. 包头三件事：pts、关键帧标志、配置帧标志
 * 3. 跨 chunk 粘包 / 半包，以及旋转后的新会话包
 * 4. 异常包长时能报错而不是卡死
 * 5. 从 Annex-B 里取 SPS 拼 avc1.PPCCLL
 */
import assert from 'node:assert/strict'

import {
  buildPacketHeader,
  buildSessionHeader,
  codecString,
  createPacketReader,
  findSps,
} from '../desktop/electron/middleware/screene/protocol.js'

const W = 1080
const H = 1920

function codecHeader(codec = 'h264') {
  return Buffer.from(codec.padEnd(4, ' '), 'latin1')
}

function pack(payload, opts) {
  // buildPacketHeader 给的是完整 12 字节头：8 字节 meta + 4 字节长度（占位）
  const head = buildPacketHeader(opts)
  head.writeUInt32BE(payload.length, 8)
  return Buffer.concat([head, Buffer.from(payload)])
}

// 一段"看起来像"的 H.264：SPS(0x67) + PPS(0x68) + IDR(0x65)
const SPS = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28, 0xac, 0xd9, 0x40, 0x78])
const PPS = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x68, 0xee, 0x3c, 0x80])
const IDR = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x00, 0x0f, 0xff])

// ---------------------------------------------------------------- 1 & 2
{
  const reader = createPacketReader()
  const stream = Buffer.concat([
    codecHeader(),
    buildSessionHeader(W, H),
    pack(SPS, { pts: 0, config: true }),
    pack(PPS, { pts: 0, config: true }),
    pack(IDR, { pts: 33333, key: true }),
    pack(IDR.subarray(0, 6), { pts: 66666 }),
  ])

  const { packets, error } = reader.push(stream)
  assert.equal(error, undefined)
  assert.equal(reader.info.codec, 'h264')
  assert.equal(reader.info.width, W)
  assert.equal(reader.info.height, H)
  assert.equal(reader.info.sessions, 1)
  assert.equal(packets.length, 4)

  assert.deepEqual(
    { config: packets[0].config, key: packets[0].key, pts: packets[0].pts },
    { config: true, key: false, pts: 0 },
  )
  assert.deepEqual(
    { config: packets[2].config, key: packets[2].key, pts: packets[2].pts },
    { config: false, key: true, pts: 33333 },
  )
  assert.deepEqual(Buffer.from(packets[2].data), IDR)
  assert.equal(packets[3].pts, 66666)

  console.log('✓ codec id + 会话包宽高 + 包头标志解析正确')
}

// ---------------------------------------------------------------- 3
{
  const reader = createPacketReader()
  const stream = Buffer.concat([
    codecHeader(),
    buildSessionHeader(W, H),
    pack(SPS, { config: true }),
    pack(IDR, { pts: 1000, key: true }),
    pack(IDR, { pts: 2000 }),
  ])

  const cuts = [0, 3, 9, 21, 34, stream.length]
  const got = []
  for (let i = 0; i < cuts.length - 1; i++)
    got.push(...reader.push(stream.subarray(cuts[i], cuts[i + 1])).packets)

  assert.equal(got.length, 3, `半包重组后应得 3 个包，实得 ${got.length}`)
  assert.equal(got[1].key, true)
  assert.equal(reader.info.width, W)
  console.log('✓ 跨 chunk 粘包 / 半包能重组')
}

// ---------------------------------------------------------------- 3b
{
  // 旋转屏幕后 server 会再发一次会话包，宽高要跟着更新
  const reader = createPacketReader()
  const stream = Buffer.concat([
    codecHeader(),
    buildSessionHeader(1080, 1920),
    pack(IDR, { pts: 1, key: true }),
    buildSessionHeader(1920, 1080),
    pack(IDR, { pts: 2, key: true }),
  ])
  const { packets } = reader.push(stream)
  assert.equal(packets.length, 2)
  assert.equal(reader.info.width, 1920)
  assert.equal(reader.info.height, 1080)
  assert.equal(reader.info.sessions, 2)
  console.log('✓ 旋转后的会话包能更新宽高')
}

// ---------------------------------------------------------------- 4
{
  const reader = createPacketReader()
  const head = buildPacketHeader({ pts: 0 })
  head.writeUInt32BE(0x7fffffff, 8) // 假长度，远超上限
  const { error } = reader.push(Buffer.concat([codecHeader(), buildSessionHeader(W, H), head]))
  assert.ok(error && error.includes('包头异常'), '异常长度应报错')
  console.log('✓ 异常包长会报错，不会卡住')
}

// ---------------------------------------------------------------- 5
{
  const sps = findSps(Buffer.concat([PPS, SPS, IDR]))
  assert.ok(sps, '应能找到 SPS')
  assert.equal(codecString(sps), 'avc1.640028')
  assert.equal(findSps(IDR), null)
  console.log('✓ SPS 解析 → avc1.640028（High@4.0）')
}

console.log('\n全部通过：视频流协议层可用。')