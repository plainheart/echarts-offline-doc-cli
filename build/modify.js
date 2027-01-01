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
  const relativePath = path.relative(assetPath, PATH_REPO_DOC_ASSETS).replace(/\\/g, '/')
  return relativePath ? `${relativePath}/` : './'
}

/**
 * @typedef {Awaited<ReturnType<import('./download')>>} AssetsMapping
 */

/**
 * @param {string} content
 * @param {string[]} sortedMappings
 * @param {AssetsMapping} assetsMapping
 * @param {string} relativePathRoot
 */
function replaceAllAssets(content, sortedMappings, assetsMapping, relativePathRoot) {
  let result = content
  for (const mapping of sortedMappings) {
    if (result.includes(mapping)) {
      const relativePath = relativePathRoot + assetsMapping[mapping].filename
      result = result.replaceAll(mapping, relativePath)
    }
  }
  return result
}

/**
 * modify assets path
 * @param {AssetsMapping} assetsMapping
 */
async function modify(assetsMapping) {
  const sortedMappings = Object.keys(assetsMapping).sort((a, b) => b.length - a.length)

  const pages = await globby(['**/*.html'], {
    cwd: PATH_REPO_DOC_PUBLIC,
    ignore: '**/documents/**',
    onlyFiles: true,
    absolute: true
  })

  // rewrite the URLs in html pages
  for (const page of pages) {
    const relativePathRoot = getRelativePath(path.dirname(page))
    let content = await fsp.readFile(page, 'utf8')
    content = replaceAllAssets(content, sortedMappings, assetsMapping, relativePathRoot)

    const faviconPath = relativePathRoot + assetsMapping[URL_ECHARTS_FAVICON].filename
    content = content.replace(
      /<head>/i,
      `<head>\n<link rel="shortcut icon" href="${faviconPath}" type="image/png">`
    )
    await fsp.writeFile(page, content, 'utf8')
  }

  // rewrite the URLs in source files
  let webpackConfig = require(PATH_REPO_DOC_BUILD_ENTRY)
  if (typeof webpackConfig === 'function') {
    webpackConfig = await webpackConfig('asf', 'production')
  }
  const webpackOutputPath = webpackConfig.output.path
  if (!webpackOutputPath) {
    throw new Error('Cannot find Webpack config output path')
  }

  const relativePathRoot = getRelativePath(webpackOutputPath)
  const files = await globby('**/*.{js,vue}', {
    cwd: PATH_REPO_DOC_SRC,
    ignore: '**/documents/**',
    onlyFiles: true,
    absolute: true,
  })
  for (const file of files) {
    let content = await fsp.readFile(file, 'utf8')
    const updated = replaceAllAssets(content, sortedMappings, assetsMapping, relativePathRoot)
    if (updated !== content) {
      await fsp.writeFile(file, updated, 'utf8')
    }
  }

  // modify the embedded ECharts script URL in the webpack config entry file
  const echartsJsPath = assetsMapping[URL_ECHARTS_JS].filename
  let webpackConfigContent = await fsp.readFile(PATH_REPO_DOC_BUILD_ENTRY, 'utf8')
  const updatedWebpackContent = webpackConfigContent.replace(
    /(EMBEDDED_ECHARTS_SCRIPT_URL)\s*:\s*[^,\n}]+/,
    `$1: ${JSON.stringify(relativePathRoot + echartsJsPath)}`
  )
  if (updatedWebpackContent === webpackConfigContent) {
    throw new Error('Failed to inject EMBEDDED_ECHARTS_SCRIPT_URL into webpack.config.js')
  }
  await fsp.writeFile(PATH_REPO_DOC_BUILD_ENTRY, updatedWebpackContent, 'utf8')

  // copy the override config file to the repo config directory
  const overrideConfigFileName = 'env.asf-override.js'
  await fsp.copyFile(
    path.resolve(__dirname, `../config/${overrideConfigFileName}`),
    path.resolve(PATH_REPO_DOC_CONFIG, overrideConfigFileName)
  )

  // modify the build script to only include the 'zh' language
  const buildScriptPath = path.resolve(PATH_REPO_DOC_BUILD, 'build-doc.js')
  const buildScriptContent = await fsp.readFile(buildScriptPath, 'utf8')
  const updatedBuildScriptContent = buildScriptContent.replace(
    /languages\s*=\s*\[\s*['"]zh['"]\s*,\s*['"]en['"]\s*\]/,
    `languages = ['zh']`
  )
  if (updatedBuildScriptContent === buildScriptContent) {
    throw new Error('Failed to override languages list in build-doc.js')
  }
  await fsp.writeFile(buildScriptPath, updatedBuildScriptContent, 'utf8')
}

module.exports = modify
