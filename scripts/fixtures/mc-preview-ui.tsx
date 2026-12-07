import React from 'react'
import { createRoot } from 'react-dom/client'
import * as ReactDOM from 'react-dom'
import * as jsxRuntime from 'react/jsx-runtime'
import * as dialogs from '../../src/renderer/src/components/InteractionDialogs'
import { themeCssVariables } from '../../src/shared/appTheme'
import { buildNavigationDefinitions } from '../../src/renderer/src/navigationDefinitions'
import { resolveFeatureModule } from '../../src/renderer/src/featurePluginDefinitions'
import { ReplyImagesProvider, ReplyMarkdown } from '../../src/renderer/src/components/ReplyImages'
import catalog from '../../src/shared/featurePluginCatalog.json'
import type { FeaturePluginDefinition } from '../../src/shared/featurePlugins'
import '../../src/renderer/src/styles.css'
import '../../src/renderer/src/palette.css'

const host = window as any
host.__modmindFeatureHost = {React,ReactDOM,jsxRuntime,dialogs}
const root = createRoot(document.getElementById('workspace')!)
let module: any, project: any
host.qaReply = async (content: string) => {
  const current = await host.qa.project()
  ReactDOM.flushSync(() => root.render(
    <ReplyImagesProvider projectPath={current.path}><ReplyMarkdown content={content} /></ReplyImagesProvider>
  ))
}
host.qaMount = async (visible = true) => {
  project = await host.qa.project()
  const manifest = catalog.find(entry => entry.id === 'mc-building') as FeaturePluginDefinition
  const featurePages = resolveFeatureModule({ id: manifest.id, name: manifest.name, version: manifest.version, enabled: true, manifest },module).pages
  const navigation = buildNavigationDefinitions({project,uiMode:'advanced',plugins:[],featurePages})
  document.querySelector('.qa-nav')!.replaceChildren(...navigation.entries.map(item=>{
    const row=document.createElement('div');row.className='qa-item'+(item.id==='building'?' active':'');row.dataset.viewId=item.id;row.textContent=item.label
    return row
  }))
  ReactDOM.flushSync(()=>root.render(visible ? React.createElement(module.PreviewWorkspace, {key:project.path,project,visible:true,hasPage:()=>true,navigate:()=>{},filesChanged:()=>{}}) : null))
}
host.qaTheme = (mode: 'light'|'dark', preset='modmind') => {
  const variables = themeCssVariables(preset,mode)
  document.documentElement.style.setProperty('--appearance-base',variables['--theme-canvas'])
  for(const [key,value] of Object.entries(variables)) document.documentElement.style.setProperty(key,value)
  document.documentElement.dataset.theme = mode
}
host.qaBackground = (enabled: boolean) => {
  const style = document.documentElement.style
  style.setProperty('--theme-canvas',enabled ? 'transparent' : style.getPropertyValue('--appearance-base'))
  document.documentElement.dataset.backgroundActive = String(enabled)
}
host.__modmindRegisterFeature = (_id:string,value:any) => {module=value;void host.qaMount()}
host.qaTheme('light')
const script=document.createElement('script');script.src=host.qa.rendererUrl;document.head.append(script)
