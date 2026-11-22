/**
 * cover-extractor.js
 * 从音频文件提取专辑封面（ID3v2 APIC / FLAC PICTURE）
 * fallback 到 CSS 渐变封面
 *
 * 导出：CoverExtractor
 */

export class CoverExtractor {
  /**
   * 从 ArrayBuffer 提取封面图片
   * @param {ArrayBuffer} arrayBuffer 音频文件原始数据
   * @returns {string|null} data URL，或 null（无封面）
   */
  static extract(arrayBuffer) {
    if (!arrayBuffer) return null;
    const bytes = new Uint8Array(arrayBuffer);

    // 检测文件类型
    if (bytes.length < 4) return null;

    // ID3v2 (MP3)
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
      return CoverExtractor._extractID3Cover(bytes);
    }

    // FLAC
    if (bytes[0] === 0x66 && bytes[1] === 0x4C && bytes[2] === 0x61 && bytes[3] === 0x43) {
      return CoverExtractor._extractFLACCover(bytes);
    }

    // OGG/OGG Vorbis
    if (bytes[0] === 0x4F && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      return CoverExtractor._extractOGGCover(bytes);
    }

    return null;
  }

  static _extractID3Cover(bytes) {
    try {
      // ID3v2 header: 10 bytes
      // byte 3-4: version, byte 5: flags
      // byte 6-9: size (synchsafe integer)
      const sizeByte = (i) => bytes[i] & 0x7F;
      const id3Size = (sizeByte(6) << 21) | (sizeByte(7) << 14) | (sizeByte(8) << 7) | sizeByte(9);
      let offset = 10;
      const end = 10 + id3Size;

      while (offset < end && offset < bytes.length - 10) {
        // Frame header: 4 bytes ID + 4 bytes size + 2 bytes flags
        const frameId = String.fromCharCode(bytes[offset], bytes[offset+1], bytes[offset+2], bytes[offset+3]);
        if (frameId === '\0\0\0\0') break;

        const frameSize = (bytes[offset+4] << 24) | (bytes[offset+5] << 16) | (bytes[offset+6] << 8) | bytes[offset+7];
        if (frameSize <= 0 || offset + 10 + frameSize > bytes.length) break;

        // APIC frame = embedded picture
        if (frameId === 'APIC') {
          const dataStart = offset + 10;
          // byte 0: text encoding (0=ISO-8859-1, 1=UTF-16)
          const encoding = bytes[dataStart];
          let pos = dataStart + 1;

          // MIME type (null-terminated)
          let mimeEnd = pos;
          while (mimeEnd < bytes.length && bytes[mimeEnd] !== 0) mimeEnd++;
          const mimeType = new TextDecoder('ascii').decode(bytes.slice(pos, mimeEnd));
          pos = mimeEnd + 1;

          // Picture type (1 byte)
          pos += 1;

          // Description (null-terminated, encoding dependent)
          if (encoding === 1) {
            // UTF-16: double null terminator
            while (pos < bytes.length - 1 && !(bytes[pos] === 0 && bytes[pos+1] === 0)) pos += 2;
            pos += 2;
          } else {
            while (pos < bytes.length && bytes[pos] !== 0) pos++;
            pos += 1;
          }

          // Picture data
          const picData = bytes.slice(pos, dataStart + frameSize);
          const blob = new Blob([picData], { type: mimeType || 'image/jpeg' });
          return URL.createObjectURL(blob);
        }

        offset += 10 + frameSize;
      }
    } catch (e) {
      console.error('ID3 cover extraction failed:', e);
    }
    return null;
  }

  static _extractFLACCover(bytes) {
    try {
      // FLAC: after "fLaC" marker, metadata blocks
      let offset = 4;
      while (offset < bytes.length - 4) {
        const isLast = (bytes[offset] & 0x80) !== 0;
        const blockType = bytes[offset] & 0x7F;
        const blockSize = (bytes[offset+1] << 16) | (bytes[offset+2] << 8) | bytes[offset+3];
        offset += 4;

        if (blockType === 6) { // PICTURE block
          // Picture type (4 bytes)
          const picType = (bytes[offset] << 24) | (bytes[offset+1] << 16) | (bytes[offset+2] << 8) | bytes[offset+3];
          let pos = offset + 4;

          // MIME type length (4 bytes) + MIME type
          const mimeLen = (bytes[pos] << 24) | (bytes[pos+1] << 16) | (bytes[pos+2] << 8) | bytes[pos+3];
          pos += 4;
          const mimeType = new TextDecoder('ascii').decode(bytes.slice(pos, pos + mimeLen));
          pos += mimeLen;

          // Description length (4 bytes) + description
          const descLen = (bytes[pos] << 24) | (bytes[pos+1] << 16) | (bytes[pos+2] << 8) | bytes[pos+3];
          pos += 4 + descLen;

          // Width(4) + Height(4) + ColorDepth(4) + IndexedColors(4)
          pos += 16;

          // Picture data length (4 bytes) + data
          const picLen = (bytes[pos] << 24) | (bytes[pos+1] << 16) | (bytes[pos+2] << 8) | bytes[pos+3];
          pos += 4;

          const picData = bytes.slice(pos, pos + picLen);
          const blob = new Blob([picData], { type: mimeType || 'image/jpeg' });
          return URL.createObjectURL(blob);
        }

        offset += blockSize;
        if (isLast) break;
      }
    } catch (e) {
      console.error('FLAC cover extraction failed:', e);
    }
    return null;
  }

  static _extractOGGCover(bytes) {
    // OGG Vorbis comment / METADATA_BLOCK_PICTURE
    // 简化实现：搜索 "METADATA_BLOCK_PICTURE" base64 编码的图片
    try {
      const text = new TextDecoder('ascii').decode(bytes.slice(0, Math.min(bytes.length, 65536)));
      const marker = 'METADATA_BLOCK_PICTURE=';
      const idx = text.indexOf(marker);
      if (idx === -1) return null;

      let end = idx + marker.length;
      while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end++;
      const b64 = text.substring(idx + marker.length, end).trim();
      if (!b64) return null;

      // 解码 base64 → FLAC PICTURE 结构
      const raw = atob(b64);
      const rawBytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) rawBytes[i] = raw.charCodeAt(i);

      // 跳过 picture type(4) + mime len(4) + mime + desc len(4) + desc + w(4) + h(4) + depth(4) + colors(4) + pic len(4)
      let pos = 4;
      const mimeLen = (rawBytes[pos] << 24) | (rawBytes[pos+1] << 16) | (rawBytes[pos+2] << 8) | rawBytes[pos+3];
      pos += 4 + mimeLen;
      const descLen = (rawBytes[pos] << 24) | (rawBytes[pos+1] << 16) | (rawBytes[pos+2] << 8) | rawBytes[pos+3];
      pos += 4 + descLen + 16;
      const picLen = (rawBytes[pos] << 24) | (rawBytes[pos+1] << 16) | (rawBytes[pos+2] << 8) | rawBytes[pos+3];
      pos += 4;

      const picData = rawBytes.slice(pos, pos + picLen);
      const blob = new Blob([picData], { type: 'image/jpeg' });
      return URL.createObjectURL(blob);
    } catch (e) {
      console.error('OGG cover extraction failed:', e);
    }
    return null;
  }

  /**
   * 生成渐变封面 fallback
   * @param {string} seed 用于生成不同颜色的种子
   * @returns {string} CSS background 值
   */
  static generateGradient(seed) {
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
      hash = seed.charCodeAt(i) + ((hash << 5) - hash);
    }
    const h1 = Math.abs(hash) % 360;
    const h2 = (h1 + 60) % 360;
    return `linear-gradient(135deg, hsl(${h1}, 70%, 50%), hsl(${h2}, 70%, 40%))`;
  }
}
