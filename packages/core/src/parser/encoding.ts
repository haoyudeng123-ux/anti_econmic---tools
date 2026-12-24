export type SupportedTextEncoding = 'utf-8' | 'gb18030';

export interface DecodedTextResult {
  text: string;
  encoding: SupportedTextEncoding;
}

export function decodeTextBuffer(bytes: Uint8Array): DecodedTextResult {
  // Handle UTF-16LE / UTF-16BE BOM (common on Windows Notepad exports)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    try {
      const decoder = new TextDecoder('utf-16le', { fatal: false });
      return {
        text: decoder.decode(bytes.subarray(2)),
        encoding: 'utf-8',
      };
    } catch {
      // Fall through to standard decoders
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    try {
      const decoder = new TextDecoder('utf-16be', { fatal: false });
      return {
        text: decoder.decode(bytes.subarray(2)),
        encoding: 'utf-8',
      };
    } catch {
      // Fall through to standard decoders
    }
  }

  // Strip UTF-8 BOM if present
  let slice = bytes;
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    slice = bytes.subarray(3);
  }

  try {
    const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
    return {
      text: utf8Decoder.decode(slice),
      encoding: 'utf-8',
    };
  } catch {
    try {
      const gbDecoder = new TextDecoder('gb18030', { fatal: true });
      return {
        text: gbDecoder.decode(slice),
        encoding: 'gb18030',
      };
    } catch {
      try {
        const fallbackGbDecoder = new TextDecoder('gb18030', { fatal: false });
        return {
          text: fallbackGbDecoder.decode(slice),
          encoding: 'gb18030',
        };
      } catch {
        const fallbackUtf8Decoder = new TextDecoder('utf-8', { fatal: false });
        return {
          text: fallbackUtf8Decoder.decode(slice),
          encoding: 'utf-8',
        };
      }
    }
  }
}
