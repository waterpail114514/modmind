// The capture window loads the same scene code without the workbench React runtime.
if (location.protocol === 'file:' && document.documentElement.dataset.itemPlacement === 'capture') {
  require('./components/capturePlacement')
} else {
  require('./itemPage')
}
