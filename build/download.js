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
  const reg = /['"]{1}((?:https?:)?\/\/.*\.(?:css|js))['"]{1}/g

  for (const html of htmlPages) {
    const content = await fsp.readFile(html, 'utf-8')
    const matches = content.matchAll(reg)
    for (const match of matches) {
      downloadSet.add(match[1])
    }
  }

  const files = await globby('**/*.{js,vue}', {
    ...globbyOptions,
    cwd: PATH_REPO_DOC_SRC
  })
  for (const file of files) {
    const content = await fsp.readFile(file, 'utf-8')
    const matches = content.matchAll(reg)
    for (const match of matches) {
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
   * @type {{[key: string]: {
   *   localPath: string,
   *   downloadUrl: string,
   *   filename: string
   * }}}
   */
  const fileMappings = {}

  const REG_URL_CSS = /url\s*\(['"]?((?:https?:\/\/)?[^'"]+)['"]?\)/g

  /**
   * @param {string} resourceUrl
   */
  async function makeDownloadPromise(resourceUrl) {
    const idx = resourceUrl.lastIndexOf('.')
    const queryMarkIdx = resourceUrl.lastIndexOf('?')
    const ext = resourceUrl.slice(idx, queryMarkIdx === -1 ? void 0 : queryMarkIdx)
    const filename = sha256(resourceUrl) + ext
    const downloadUrl = addProtocol(resourceUrl)

    await download(downloadUrl, PATH_REPO_DOC_ASSETS, { filename })

    const localPath = path.resolve(PATH_REPO_DOC_ASSETS, filename)

    // PENDING
    if (ext.endsWith('css')) {
      let cssContent = await fsp.readFile(localPath, 'utf8')
      const root = downloadUrl.slice(0, downloadUrl.lastIndexOf('/') + 1)
      const matches = cssContent.matchAll(REG_URL_CSS)
      for (const match of matches) {
        let t = match[1]
        if (t.startsWith('data:')) {
          continue
        }

        const idx = t.lastIndexOf('.')
        const queryMarkIdx = t.lastIndexOf('?')
        const ext = t.slice(idx, queryMarkIdx === -1 ? void 0 : queryMarkIdx)
        const filename = sha256(t) + ext
        if (!t.startsWith('http')) {
          t = root + t
        }
        await download(t, PATH_REPO_DOC_ASSETS, { filename })
        cssContent = cssContent.replace(match[1], filename)
        await fsp.writeFile(localPath, cssContent, 'utf8')
      }
    }

    fileMappings[resourceUrl] = {
      localPath,
      downloadUrl,
      filename
    }
  }

  await Promise.all(downloadList.map(makeDownloadPromise))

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
  const tempPath = `${localPath}.tmp`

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
