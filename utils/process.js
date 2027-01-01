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

module.exports = {
  killChildProcessTree
}
