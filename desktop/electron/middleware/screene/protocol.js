/**
 * scrcpy 视频流的切包逻辑（纯函数，方便离线自测）。
 *
 * 对齐 scrcpy 4.x 的协议（参数：send_codec_meta=true, send_frame_meta=true, send_device_meta=false）：
 *
 *   1) 4 字节 codec id（如 "h264"）
 *   2) 之后是一串 12 字节包头：
 *      - 若 header[0] & 0x80 → 会话包：只有 12 字节，[4..8) 宽、[8..12) 高（旋转/改分辨率时会再来一次）
 *      - 否则是媒体包：12 字节头 + size 字节 H.264（Annex-B）
 *          PTS 的高 3 位当标志：bit63 = 媒体包标记（0），bit62 = 配置帧，bit61 = 关键帧
 *
 * 参考：scrcpy app/src/demuxer.c 里 sc_demuxer_recv_header 的注释。
 */
export function createPacketReader() {
  let buffer = Buffer.alloc(0)
  let codecReady = false

  const info = { codec: '', width: 0, height: 0, sessions: 0 }

  return {
    info,

    /** 已经收到 codec id 和至少一次会话包（宽高已知） */
    get ready() {
      return codecReady && info.width > 0
    },

    get buffered() {
      return buffer.length
    },

    /**
     * 喂一段字节，返回这次能切出来的东西。
     * @param {Buffer} chunk
     * @returns {{packets: Array<{pts:number,key:boolean,config:boolean,data:Uint8Array}>, error?: string}}
     */
    push(chunk) {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
      const packets = []

      if (!codecReady) {
        if (buffer.length < 4)
          return { packets }
        info.codec = (buffer.subarray(0, 4).toString('latin1').trim() || 'h264')
        buffer = buffer.subarray(4)
        codecReady = true
      }

      while (buffer.length >= 12) {
        const first = buffer[0]

        // 会话包：只带宽高，没有负载
        if (first & 0x80) {
          info.width = buffer.readUInt32BE(4)
          info.height = buffer.readUInt32BE(8)
          info.sessions += 1
          buffer = buffer.subarray(12)
          continue
        }

        const size = buffer.readUInt32BE(8)
        if (size > 8 * 1024 * 1024)
          return { packets, error: `包头异常（${size} 字节）` }
        if (buffer.length < 12 + size)
          break

        const meta = buffer.readBigUInt64BE(0)
        const data = buffer.subarray(12, 12 + size)
        buffer = buffer.subarray(12 + size)
        packets.push({
          pts: Number(meta & 0x1FFFFFFFFFFFFFFFn),
          config: ((meta >> 62n) & 1n) === 1n,
          key: ((meta >> 61n) & 1n) === 1n,
          data: Uint8Array.from(data),
        })
      }

      return { packets }
    },
  }
}

/** 组一个 12 字节媒体包头（自测用） */
export function buildPacketHeader({ pts = 0, key = false, config = false } = {}) {
  let meta = BigInt(pts) & 0x1FFFFFFFFFFFFFFFn
  if (key)
    meta |= 1n << 61n
  if (config)
    meta |= 1n << 62n
  const header = Buffer.alloc(12)
  header.writeBigUInt64BE(meta, 0)
  return header
}

/** 组一个 12 字节会话包头（自测用） */
export function buildSessionHeader(width, height, clientResized = false) {
  const header = Buffer.alloc(12)
  header[0] = 0x80
  header[3] = clientResized ? 1 : 0
  header.writeUInt32BE(width, 4)
  header.writeUInt32BE(height, 8)
  return header
}

export { codecString, findSps } from './avc.js'