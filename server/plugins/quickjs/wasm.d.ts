// The package exports the raw WASM binary. Bun's file import resolves to
// a path in both source and compiled builds.
declare module '@jitl/quickjs-wasmfile-release-sync/wasm' {
  const path: string
  export default path
}
