const path = require('node:path')
const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const { globby } = require('globby')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')

/** @type {(str: string) => string} */
const sha256 = str => crypto.createHash('sha256').update(str).digest('hex')

const {
  PATH_REPO_DOC_ASSETS,
  PATH_REPO_DOC_PUBLIC,
  PATH_REPO_DOC_SRC,
  URL_ECHARTS_JS,
  URL_ECHARTS_LOGO,
  URL_ECHARTS_FAVICON
} = require('../config')

/**
 * @param {string} url
 */
function addProtocol(url) {
  if (url.startsWith('//')) {
    url = 'https:' + url
  }
  return url
}

/**
 * @param {string} url
 */
function extractExt(url) {
  try {
    const pathname = new URL(addProtocol(url)).pathname
    return path.extname(pathname)
  } catch {
    const cleanUrl = url.split(/[?#]/)[0]
    return path.extname(cleanUrl)
  }
}

async function findDownloadList() {
  const globbyOptions = {
    cwd: PATH_REPO_DOC_PUBLIC,
    ignore: '**/documents/**',
    onlyFiles: true,
    absolute: true
  }

  const htmlPages = await globby('**/*.html', globbyOptions)

  const downloadSet = new Set([
    URL_ECHARTS_JS,
    URL_ECHARTS_LOGO,
    URL_ECHARTS_FAVICON,
  ])
  const reg = /['"]((?:https?:)?\/\/[^'"]+\.(?:css|js)(?:\?[^'"]*)?)['"]/g

  for (const html of htmlPages) {
    const content = await fsp.readFile(html, 'utf-8')
    for (const match of content.matchAll(reg)) {
      downloadSet.add(match[1])
    }
  }

  const files = await globby('**/*.{js,vue}', {
    ...globbyOptions,
    cwd: PATH_REPO_DOC_SRC
  })
  for (const file of files) {
    const content = await fsp.readFile(file, 'utf-8')
    for (const match of content.matchAll(reg)) {
      downloadSet.add(match[1])
    }
    // TODO url in local CSS files
  }

  return Array.from(downloadSet)
    // PENDING
    .filter(url => !url.includes('.jsdelivr.net'))
}

async function downloadAll() {
  const downloadList = await findDownloadList()

  /**
   * @type {Record<string, {
   *   localPath: string,
   *   downloadUrl: string,
   *   filename: string
   * }>}
   */
  const fileMappings = {}

  /**
   * Set of already downloaded asset filenames to avoid duplicate downloads.
   * For example, if a CSS file references the same font or image multiple times,
   * it will only be downloaded once.
   * @type {Set<string>}
   */
  const downloadedAssets = new Set()

  const REG_URL_CSS = /url\s*\(\s*['"]?([^'")]+)['"]?\s*\)/g

  /**
   * @param {string} resourceUrl
   */
  async function downloadResource(resourceUrl) {
    const ext = extractExt(resourceUrl)
    const filename = sha256(resourceUrl) + ext
    const downloadUrl = addProtocol(resourceUrl)

    const localPath =  await download(downloadUrl, PATH_REPO_DOC_ASSETS, { filename })
    downloadedAssets.add(filename)

    // PENDING
    if (ext.toLowerCase().endsWith('css')) {
      let cssContent = await fsp.readFile(localPath, 'utf8')
      const matches = Array.from(cssContent.matchAll(REG_URL_CSS))
      const replacedTokens = new Set()
      for (const match of matches) {
        const rawRef = match[1].trim()
        if (!rawRef || rawRef.startsWith('data:') || rawRef.startsWith('#')) {
          continue
        }

        const resolvedAssetUrl = new URL(rawRef, downloadUrl).href
        const assetExt = extractExt(resolvedAssetUrl)
        const assetFilename = sha256(resolvedAssetUrl) + assetExt

        if (!downloadedAssets.has(assetFilename)) {
          await download(resolvedAssetUrl, PATH_REPO_DOC_ASSETS, { filename: assetFilename })
          downloadedAssets.add(assetFilename)
        }

        if (!replacedTokens.has(rawRef)) {
          cssContent = cssContent.replaceAll(rawRef, assetFilename)
          replacedTokens.add(rawRef)
        }
      }

      if (replacedTokens.size > 0) {
        await fsp.writeFile(localPath, cssContent, 'utf8')
      }
    }

    fileMappings[resourceUrl] = {
      localPath,
      downloadUrl,
      filename
    }
  }

  for (const resourceUrl of downloadList) {
    await downloadResource(resourceUrl)
  }

  return fileMappings
}

/**
 * Download a resource from the given URL to the specified destination.
 * @param {string} resourceUrl - The URL of the resource to download.
 * @param {string} dest - The destination directory to save the downloaded file.
 * @param {object} [options] - Optional parameters.
 * @param {string} [options.filename] - The filename to save the resource as.
 * @param {number} [options.timeout] - The timeout for the download request in milliseconds. Defaults to 20000 (20 seconds).
 * @returns {Promise<string>} - Resolves with the local path of the downloaded file.
 */
async function download(resourceUrl, dest, options = {}) {
  const { filename, timeout = 20e3 } = options

  const parsedUrl = new URL(resourceUrl)
  const defaultName = path.basename(parsedUrl.pathname) || 'download'
  const localPath = path.resolve(dest, filename || defaultName)
  const tempPath = `${localPath}.${process.pid}.${Date.now()}.tmp`

  await fsp.mkdir(path.dirname(localPath), { recursive: true })

  const response = await fetch(resourceUrl, { signal: AbortSignal.timeout(timeout) })
  if (!response.ok) {
    throw new Error(`Failed to fetch ${resourceUrl}: ${response.status} ${response.statusText}`)
  }
  if (!response.body) {
    throw new Error(`Response body is empty for ${resourceUrl}`)
  }

  try {
    const nodeReadable = Readable.fromWeb(response.body)
    const writeStream = fs.createWriteStream(tempPath)
    await pipeline(nodeReadable, writeStream)

    await fsp.rename(tempPath, localPath)
    return localPath
  } catch (err) {
    await fsp.unlink(tempPath).catch(() => {})
    throw err
  }
}

module.exports = downloadAll
