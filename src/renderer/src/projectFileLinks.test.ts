import { it, expect } from 'vitest'
import { markdownProjectFile, validProjectFile } from '../../shared/projectFileLinks'
import { renderWorkbenchMarkdown } from './workbenchMarkdown'

it('accepts relative project files and rejects decoded traversal, external paths and filesystem streams', () => {
  expect(markdownProjectFile('docs/%E8%AF%B4%E6%98%8E%20v1.md')).toBe('docs/说明 v1.md')
  for (const link of ['../other.jar','%2e%2e/x','%2Fevil','C%3a/a','%5c%5cserver%5cb','a:b','//host/a','a//b','NUL.txt','file%00.jar','%zz']) {
    expect(markdownProjectFile(link)).toBeUndefined()
  }
})
it('resolves ordinary relative links and absolute links inside the same project', () => {
  const root = 'D:\\Samples\\demo-project'
  for (const href of ['src/Items.java', './src/Items.java#L22', 'd:/samples/demo-project/src/Items.java', '/D:/Samples/demo-project/src/Items.java']) {
    expect(markdownProjectFile(href, root)).toBe('src/Items.java')
  }
  for (const href of ['//server/a', '../a', '/etc/passwd', 'D:/Samples/demo-project-2/x.jar', '/D:/Samples/demo-project/%2e%2e/x', 'file:///C:/x', '#topic', 'https://example.org/x.jar']) {
    expect(markdownProjectFile(href, root)).toBeUndefined()
  }
  expect(markdownProjectFile('docs/说明%20v1.md')).toBe('docs/说明 v1.md')
})

it('renders ordinary Markdown file links in both chat surfaces', () => {
  for (const sources of [false, true]) {
    const html = renderWorkbenchMarkdown('[源码](src/main/Items.java) [配置](<D:/Samples/demo-project/配置 1.json>) [网站](https://example.org) [正文](#topic)', sources, 'D:/Samples/demo-project')
    expect(html).toContain('data-project-file="src/main/Items.java">源码')
    expect(html).toContain('data-project-file="配置 1.json">配置')
    expect(html).toContain('href="https://example.org"')
    expect(html).not.toContain('data-project-file="#topic"')
  }
})

it('validates the actual path again when acting on a file link', () => {
  expect(validProjectFile('build/libs/测试.jar')).toBe('build/libs/测试.jar')
  expect(validProjectFile('../other.jar')).toBeUndefined()
  expect(markdownProjectFile('modmind-file:build.gradle')).toBeUndefined()
})
