// Both windows use the same bundled models, resources and camera implementation.
if (document.currentScript?.hasAttribute('data-building-capture')) {
  // @ts-expect-error The bundled WebGL renderer is JavaScript.
  void import('./capture-renderer.js').then(({ renderSavedBuild }) => {
    Object.assign(window, { renderSavedBuild })
  })
} else {
  // @ts-expect-error The bundled React workspace is JSX.
  void import('./workspace.jsx')
}
