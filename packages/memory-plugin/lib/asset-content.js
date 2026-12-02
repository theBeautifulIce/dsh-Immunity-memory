import { createHash } from 'node:crypto'

export const assetFingerprint = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const fail = (code, message) => Object.assign(new Error(message), { code })

// Byte offsets let a caller concatenate exact UTF-8, including a BOM and CRLF.
export function assetPage(bytes, fingerprint, offset, expected) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length || (bytes[offset] & 0xc0) === 0x80) {
    throw fail('INVALID_ARGUMENT', '请选择返回的 UTF-8 字节偏移。')
  }
  if ((offset > 0 || expected !== undefined) && fingerprint !== expected) {
    throw fail('REVISION_CONFLICT', '资产的版本已变化，请从第一页重新读取。')
  }
  let end = Math.min(offset + 8192, bytes.length)
  while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--
  const slice = bytes.subarray(offset, end)
  let text
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(slice) }
  catch { throw fail('ASSET_NOT_TEXT', '此资产不是 UTF-8 文本脚本。') }
  if (text.includes('\0')) throw fail('ASSET_NOT_TEXT', '此资产含二进制内容。')
  return { text, offset, nextOffset: end < bytes.length ? end : null, totalBytes: bytes.length, fingerprint }
}

export function assetSummaryPayload(record) {
  if (record?.kind !== 'asset' || record.payload?.locatorKind !== 'inline_script') return record?.payload
  const { sourceText, ...metadata } = record.payload
  return metadata
}
