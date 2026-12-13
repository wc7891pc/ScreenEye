/**
 * H.264 的 SPS 解析（浏览器和 Node 都能跑，不依赖 Buffer）。
 * 用途：从 Annex-B 码流里取 profile/compat/level，拼成 WebCodecs 需要的 avc1.PPCCLL。
 */
/** 从 Annex-B 里取 SPS 的 profile / compat / level，用来拼 avc1.PPCCLL */
export function findSps(bytes) {
  for (let i = 0; i + 5 < bytes.length; i++) {
    if (bytes[i] !== 0 || bytes[i + 1] !== 0)
      continue
    let nal = -1
    if (bytes[i + 2] === 1)
      nal = i + 3
    else if (bytes[i + 2] === 0 && bytes[i + 3] === 1)
      nal = i + 4
    if (nal < 0 || nal + 3 >= bytes.length)
      continue
    if ((bytes[nal] & 0x1F) === 7)
      return { profile: bytes[nal + 1], compat: bytes[nal + 2], level: bytes[nal + 3] }
  }
  return null
}

export function codecString(sps) {
  const hex = value => value.toString(16).padStart(2, '0')
  return `avc1.${hex(sps.profile)}${hex(sps.compat)}${hex(sps.level)}`
}