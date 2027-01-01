const readline = require('node:readline')
const { spawn } = require('cross-spawn')

/**
 * Kill the given child process and its process tree
 * @param {import('node:child_process').ChildProcess} child
 * @param {NodeJS.Signals} [signal='SIGTERM']
 */
function killChildProcessTree(child, signal = 'SIGTERM') {
  if (!child || !child.pid) {
    return Promise.resolve()
  }

  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      const killer = spawn(
        'taskkill',
        [
          '/pid',
          `${child.pid}`,
          '/T', // kill child process tree
          '/F'  // forcefully terminate the process
        ], {
        stdio: 'ignore',
        windowsHide: true
      })
      killer.on('close', resolve)
      killer.on('error', resolve)
    })
  } else {
    try {
      // kill the child process tree using negative PID
      // with spawn `detached: true`, the child process becomes the leader of a new process group
      process.kill(-child.pid, signal)
    } catch {
      try {
        child.kill(signal)
      } catch {}
    }
    return Promise.resolve()
  }
}



let isCtrlCHandlerSetup = false
/** @type {((signal: 'SIGINT') => void) | null} */
let activeCtrlCHandler = null
/**
 * Sets up a fallback listener for Ctrl+C in Windows PowerShell or CMD.
 * It captures the keypress event and triggers the interrupt handler.
 * @param {(signal: 'SIGINT') => void} onInterrupt
 */
function setupWindowsCtrlCHandler(onInterrupt) {
  if (process.platform !== 'win32' || !process.stdin.isTTY) {
    return
  }

  activeCtrlCHandler = onInterrupt

  if (!isCtrlCHandlerSetup) {
    isCtrlCHandlerSetup = true
    // listen for keypress events on the standard input to detect Ctrl+C
    readline.emitKeypressEvents(process.stdin)
    process.stdin.on('keypress', (_str, key) => {
      if (key && key.ctrl && key.name === 'c' && activeCtrlCHandler) {
        activeCtrlCHandler('SIGINT')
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
  activeCtrlCHandler = null
  if (process.platform === 'win32' && process.stdin.isTTY) {
    try {
      process.stdin.setRawMode(false)
      process.stdin.pause()
    } catch {}
  }
}

module.exports = {
  killChildProcessTree,
  setupWindowsCtrlCHandler,
  restoreWindowsTerminal
}
