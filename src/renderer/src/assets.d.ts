// Vite resolves these imports to emitted-asset URLs at build time. Declared by
// hand rather than pulled from "vite/client" because tsconfig pins
// `types: ["node"]`, which excludes Vite's ambient bundle.

declare module '*.png' {
  const url: string
  export default url
}

declare module '*.svg' {
  const url: string
  export default url
}

declare module '*?worker' {
  const WorkerFactory: new () => Worker
  export default WorkerFactory
}
