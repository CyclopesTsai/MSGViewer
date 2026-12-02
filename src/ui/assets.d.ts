declare module '*.png' {
  /** esbuild 以 dataurl 載入，內嵌為 data:image/png;base64,…（不產生任何網路請求） */
  const src: string;
  export default src;
}
