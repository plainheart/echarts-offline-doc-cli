const path = require('node:path')
const readline = require('node:readline')
const fse = require('fs-extra')
const { default: chalk } = require('chalk')
const Spinnies = require('spinnies')
const { spawn } = require('cross-spawn')
const { globby } = require('globby')
const { killChildProcessTree } = require('./utils/process')

const config = require('./config')
const {
  PATH_DIST,
  PATH_TMP,
  PATH_REPO_DOC,
  PATH_REPO_DOC_PUBLIC
} = config

const isVerbose = process.argv.includes('--verbose')

const spinners = new Spinnies({
  succeedPrefix : '✔️',
  failPrefix: '❌',
  disableSpins: isVerbose
})

const SPINNER_MAIN = 'spinner-main'

/**
 * @import {ChildProcess} from 'node:child_process'
 */

/** @type {ChildProcess | null} */
let activeChild = null
let isInterrupted = false

/**
 * Remove the temporary files forcefully
 */
function forceRemoveTmp() {
  return fse.rm(PATH_TMP, {
    force: true,
    recursive: true,
    maxRetries: 5,
    retryDelay: 300
  })
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 * @param {string} processName
 * @returns {Promise<void>}
 */
function createSpawn(command, args, cwd, processName) {
  return new Promise((resolve, reject) => {
    if (isInterrupted) {
      return reject(new Error('Process interrupted by user'))
    }

    const child = spawn(
      command,
      args,
      {
        cwd,
        stdio: isVerbose ? ['ignore', 'inherit', 'inherit'] : ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        // detached: true allows killing the process tree using negative PID on non-Windows platforms
        detached: process.platform !== 'win32'
      }
    )
    activeChild = child

    let stderr = ''
    if (!isVerbose && child.stderr) {
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString()
      })
    }

    child
      .on('error', (err) => {
        if (activeChild === child) {
          activeChild = null
        }
        reject(err)
      })
      .on('close', (code) => {
        if (activeChild === child) {
          activeChild = null
        }
        if (isInterrupted) {
          return reject(new Error('Process interrupted by user'))
        }
        if (code) {
          stderr = stderr.trim()
          const detail = stderr ? `\n${stderr}` : ''
          reject(new Error(`Failed to ${processName} (exit code: ${code})${detail}`))
        } else {
          resolve()
        }
      })
  })
}

async function checkoutDocRepo() {
  const docRepo = config.DOC_REPO

  spinners.add(SPINNER_MAIN, {
    color: 'yellow',
    text: `Checking out doc repo from ${docRepo}...`
  })

  const cwd = PATH_REPO_DOC
  const processName = 'check out doc repo'

  try {
    await fse.ensureDir(cwd)

    await createSpawn('git', ['init'], cwd, processName)

    await createSpawn(
      'git', ['remote', 'add', 'origin', docRepo],
      cwd,
      processName
    )

    await createSpawn(
      'git', ['config', 'core.sparseCheckout', 'true'],
      cwd,
      processName
    )

    const checkoutList = [
      '/zh/',
      '/src/',
      '/public/lib/',
      '/public/zh/',
      '/config/',
      '/dep/',
      '/build/',
      '/tool/',
      // FIXME has unused large files
      '/asset/',
      '/package.json',
      '/package-lock.json',
      '/build.js'
    ]

    await fse.writeFile(
      path.resolve(cwd, '.git/info/sparse-checkout'),
      checkoutList.join('\n'),
      'utf-8'
    )

    await createSpawn(
      'git', ['fetch', 'origin', 'HEAD', '--no-tags', '--depth', '1', '--filter', 'blob:none'],
      cwd,
      processName
    )

    await createSpawn(
      'git', ['checkout', 'FETCH_HEAD'],
      cwd,
      processName
    )

    spinners.succeed(SPINNER_MAIN, {
      text: 'Check out doc repo, done.'
    })
    console.log()
  }
  catch (e) {
    if (!isInterrupted) {
      spinners.fail(SPINNER_MAIN, {
        color: 'red'
      })
    }

    // TODO wrap error
    throw e
  }
}

async function install() {
  spinners.add(SPINNER_MAIN, {
    color: 'yellow',
    text: 'Installing dependencies...'
  })

  const processName = 'install dependencies'

  try {
    await createSpawn(
      config.USE_CNPM ? 'cnpm' : 'npm',
      ['ci'],
      PATH_REPO_DOC,
      processName
    )

    spinners.succeed(SPINNER_MAIN, {
      text: 'Install dependencies, done.'
    })
    console.log()
  }
  catch (e) {
    if (!isInterrupted) {
      spinners.fail(SPINNER_MAIN, {
        color: 'red'
      })
    }

    // TODO wrap error
    throw e
  }
}

/**
 * @param {string} html
 * @param {string} snippet
 */
function injectBeforeBodyEnd(html, snippet) {
  const lowerHtml = html.toLowerCase()
  const bodyCloseIdx = lowerHtml.lastIndexOf('</body>')
  if (bodyCloseIdx !== -1) {
    return html.slice(0, bodyCloseIdx) + snippet + html.slice(bodyCloseIdx)
  }
  return html + snippet
}

async function build() {
  spinners.add(SPINNER_MAIN, {
    color: 'yellow',
    text: 'Building...'
  })

  await fse.remove(PATH_DIST)

  const processName = 'build'

  try {
    await createSpawn(
      'npm', ['run', 'build:site'],
      PATH_REPO_DOC,
      processName
    )

    await createSpawn(
      'node', ['build.js', '--env', 'asf'],
      PATH_REPO_DOC,
      processName
    )

    const publicDist = path.resolve(PATH_DIST, './public')
    await Promise.all([
      // copy to dist
      fse.copy(PATH_REPO_DOC_PUBLIC, publicDist),
      // copy index redirect
      fse.copy(
        path.resolve(__dirname, 'config/index-redirect.html'),
        path.resolve(PATH_DIST, 'index.html')
      )
    ])

    /** @type {import('globby').GlobbyOptions} */
    const globbyOptions = {
      cwd: publicDist,
      absolute: true,
      onlyFiles: true
    }

    // delete all '-content.html' files
    const deleteFiles = await globby(['**/*-content.html'], globbyOptions)
    await Promise.all(deleteFiles.map(file => fse.remove(file)))

    // inject view online button into all html files
    const viewOnlineScript = require('./config/view-online')()
    const htmls = await globby(['**/*.html'], globbyOptions)
    for (const html of htmls) {
      let content = await fse.readFile(html, 'utf8')
      // hide lang switcher
      content = content.replace(
        /<head>/i,
        `<head><style>#header .lang{display:none!important}</style>`
      )
      // inject view online button
      content = injectBeforeBodyEnd(content, viewOnlineScript)
      await fse.writeFile(html, content, 'utf8')
    }

    spinners.succeed(SPINNER_MAIN, {
      text: 'Build, done.'
    })
    console.log()
  }
  catch (e) {
    if (!isInterrupted) {
      spinners.fail(SPINNER_MAIN, {
        color: 'red'
      })
    }

    throw e
  }
}

/**
 * clean up temporary files
 * @param {boolean} suppressError
 */
async function cleanup(suppressError) {
  spinners.add(SPINNER_MAIN, {
    color: 'yellow',
    text: `Cleaning up temp files: ${PATH_TMP}`
  })

  try {
    await forceRemoveTmp()

    spinners.succeed(SPINNER_MAIN, {
      text: 'Clean up temp files, done.'
    })
    console.log()
  } catch (e) {
    spinners.fail(SPINNER_MAIN, {
      color: 'red'
    })

    if (!suppressError) {
      throw e
    }
  }
}

let isCtrlCHandlerSetup = false
/**
 * Sets up a fallback listener for Ctrl+C in Windows PowerShell or CMD.
 * It captures the keypress event and triggers the interrupt handler.
 */
function setupWindowsCtrlCHandler() {
  if (process.platform !== 'win32' || !process.stdin.isTTY) {
    return
  }

  if (!isCtrlCHandlerSetup) {
    isCtrlCHandlerSetup = true
    // listen for keypress events on the standard input to detect Ctrl+C
    readline.emitKeypressEvents(process.stdin)
    process.stdin.on('keypress', (_str, key) => {
      if (key && key.ctrl && key.name === 'c') {
        handleInterrupt('SIGINT')
      }
    })
  }

  process.stdin.setRawMode(true)
  process.stdin.resume()
}

/**
 * Restores the Windows terminal to its normal input mode if it was previously set to raw mode.
 * This helps prevent issues with the terminal cursor and input behavior after the program exits.
 */
function restoreWindowsTerminal() {
  if (process.platform === 'win32' && process.stdin.isTTY) {
    try {
      process.stdin.setRawMode(false)
      process.stdin.pause()
    } catch {}
  }
}

/**
 * Handle interrupt signals (SIGINT/Ctrl+C, SIGTERM),
 * clean up temporary files and child processes before exit
 *
 * @param {'SIGINT' | 'SIGTERM'} signal
 */
async function handleInterrupt(signal) {
  if (isInterrupted) {
    return
  }
  isInterrupted = true

  restoreWindowsTerminal()

  try {
    spinners.stopAll('stopped')
  } catch {}

  console.log(chalk.yellow(`\n\nReceived ${signal}, cleaning up before exit...`))

  // kill any active child processes before exiting
  // release any resources held by the child process
  await killChildProcessTree(activeChild)
  activeChild = null

  try {
    await forceRemoveTmp()
    console.log(chalk.green('✔️ Cleanup done.'))
  } catch (err) {
    console.error(chalk.red(`❌ Failed to remove temp dir (${PATH_TMP}): ${err.message}`))
  }

  // standard exit code: 128 + signal number
  // (2 for SIGINT)
  // (15 for SIGTERM)
  process.exit(signal === 'SIGINT' ? 130 : 143)
}

module.exports = async function run() {
  if (isVerbose) {
    console.log('Platform:', process.platform)
  }

  setupWindowsCtrlCHandler()
  process.once('SIGINT', handleInterrupt)
  process.once('SIGTERM', handleInterrupt)

  try {
    // cleanup first
    await cleanup()

    // checkout doc repo
    await checkoutDocRepo()

    // install necessary dependencies
    await install()

    // download
    const download = require('./build/download')
    const assetsMapping = await download()

    // do some modifications
    const modify = require('./build/modify')
    await modify(assetsMapping)

    // build the documentation
    await build()
  } catch (e) {
    if (!isInterrupted) {
      process.exitCode = 1
      console.error(chalk.red(e?.stack || e))
    }
  } finally {
    restoreWindowsTerminal()

    if (!isInterrupted) {
      await cleanup(!isVerbose)
    }
  }
}
