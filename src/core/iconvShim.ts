/**
 * iconv-lite 的替身：msgreader 只用到 `iconv.decode()`。
 * 改用平台內建 TextDecoder，避免在瀏覽器端引入 Buffer polyfill，
 * 也讓 Node（測試、CLI）與瀏覽器（App）走同一條解碼路徑。
 *
 * 由建置設定（esbuild alias / vitest alias）把 `iconv-lite` 指向本檔。
 */
import { decodeBytes } from './encoding';

export function decode(bytes: ArrayLike<number>, encoding: string): string {
  return decodeBytes(bytes, encoding);
}

export function encode(): never {
  throw new Error('iconv encode is not supported in MSG Viewer');
}

export function encodingExists(): boolean {
  return true;
}

export default { decode, encode, encodingExists };
