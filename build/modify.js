const path = require('node:path')
const fsp = require('node:fs/promises')
const { globby } = require('globby')

const {
  PATH_REPO_DOC_ASSETS,
  PATH_REPO_DOC_PUBLIC,
  PATH_REPO_DOC_SRC,
  PATH_REPO_DOC_BUILD,
  PATH_REPO_DOC_BUILD_ENTRY,
  PATH_REPO_DOC_CONFIG,
  URL_ECHARTS_FAVICON,
  URL_ECHARTS_JS,
} = require('../config')

function getRelativePath(assetPath) {
  return path.relative(assetPath, PATH_REPO_DOC_ASSETS).replace(/\\/g, '/')
}

/**
 * modify assets path
 * @param {Awaited<ReturnType<import('./download')>>} assetsMapping
 */
async function modify(assetsMapping) {
  const mappings = Object.keys(assetsMapping)

  const pages = await globby(['**/*.html'], {
    cwd: PATH_REPO_DOC_PUBLIC,
    ignore: '**/documents/**',
    onlyFiles: true,
    absolute: true
  })

  // rewrite the URLs in html pages
  for (const page of pages) {
    const relativePathRoot = getRelativePath(path.dirname(page)) + '/'
    let content = await fsp.readFile(page, 'utf8')
    for (const mapping of mappings) {
      const relativePath = relativePathRoot + assetsMapping[mapping].filename
      content = content.replace(mapping, relativePath)
    }
    const faviconPath = relativePathRoot + assetsMapping[URL_ECHARTS_FAVICON].filename
    content = content.replace('<head>', `<head>\n<link rel="shortcut icon" href="${faviconPath}" type="image/png">`)
    await fsp.writeFile(page, content, 'utf8')
  }

  // rewrite the URLs in source files
  let webpackConfig = require(PATH_REPO_DOC_BUILD_ENTRY)
  if (typeof webpackConfig === 'function') {
    webpackConfig = await webpackConfig('asf', 'production')
  }
  const relativePathRoot = getRelativePath(webpackConfig.output.path) + '/'
  const files = await globby('**/*.{js,vue}', {
    cwd: PATH_REPO_DOC_SRC,
    ignore: '**/documents/**',
    onlyFiles: true,
    absolute: true,
  })
  for (const file of files) {
    let content = await fsp.readFile(file, 'utf8')
    for (const mapping of mappings) {
      const relativePath = relativePathRoot + assetsMapping[mapping].filename
      content = content.replace(mapping, relativePath)
    }
    await fsp.writeFile(file, content, 'utf8')
  }

  // modify the embedded ECharts script URL in the webpack config entry file
  let webpackConfigContent = await fsp.readFile(PATH_REPO_DOC_BUILD_ENTRY, 'utf8')
  webpackConfigContent = webpackConfigContent.replace(
    'configEnv.EMBEDDED_ECHARTS_SCRIPT_URL',
    JSON.stringify(relativePathRoot + assetsMapping[URL_ECHARTS_JS].filename)
  )
  await fsp.writeFile(PATH_REPO_DOC_BUILD_ENTRY, webpackConfigContent, 'utf8')

  // copy the override config file to the repo config directory
  const overrideConfigFileName = 'env.asf-override.js'
  await fsp.copyFile(
    path.resolve(__dirname, `../config/${overrideConfigFileName}`),
    path.resolve(PATH_REPO_DOC_CONFIG, overrideConfigFileName)
  )

  // modify the build script to only include the 'zh' language
  const buildScriptPath = path.resolve(PATH_REPO_DOC_BUILD, 'build-doc.js')
  const buildScriptContent = await fsp.readFile(buildScriptPath, 'utf8')
  await fsp.writeFile(
    buildScriptPath,
    buildScriptContent.replace(`languages = ['zh', 'en']`, `languages = ['zh']`),
    'utf8'
  )
}

module.exports = modify
