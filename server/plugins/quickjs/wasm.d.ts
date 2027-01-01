/** What Bun gives for `import path from './x.wasm' with { type: 'file' }`. Vite declares the module without exports. */
declare module '*.wasm' {
  const path: string
  export default path
}
