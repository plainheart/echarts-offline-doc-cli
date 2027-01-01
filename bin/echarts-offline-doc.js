#!/usr/bin/env node

'use strict'

const path = require('node:path')
const { program } = require('commander')
const { spawn } = require('cross-spawn')
const { version } = require('../package.json')
const { killChildProcessTree } = require('../utils/process')
const config = require('../config')

process.on('uncaughtException', (err) => {
  console.error('An uncaught error occurred:\n', err?.stack || err)
  process.exit(1)
})

process.on('unhandledRejection', (reason) => {
  console.error('An unhandled promise rejection occurred:\n', reason?.stack || reason)
  process.exit(1)
})

program
  .helpOption('-h, --help', '查看帮助信息')
  .version(version, '-v, --version')
  .usage('[options]')
  .option('-b, --build', '构建离线文档')
  // .option('-t, --target <dir>', '离线文档存储目录')
  .option('-p, --proxy <url>', 'echarts-doc 文档仓库代理镜像地址')
  .option('-c, --cnpm', '使用 `cnpm` 安装依赖')
  .option('-s, --serve', '开启一个 HTTP Server 查看离线文档')
  .option('-l, --local', '本地查看离线文档')
  .option('--verbose', '输出调试日志')
  .parse(process.argv)

const options = program.opts()

if (options.verbose) {
  console.log('cli options:', options)
}

if (options.build) {
  if (typeof options.proxy === 'string' && options.proxy.trim()) {
    config.DOC_REPO = options.proxy.trim()
  }

  config.USE_CNPM = !!options.cnpm

  // TODO
  // if (options.target) {}

  require('..')()
}
else {
  const child = spawn('npm', ['run', options.local ? 'local' : 'serve'], {
    cwd: path.resolve(__dirname, '../'),
    stdio: 'inherit',
    windowsHide: true,
    detached: process.platform !== 'win32'
  })

  /** @type {NodeJS.Signals[]} */
  const signals = ['SIGINT', 'SIGTERM']
  for (const signal of signals) {
    process.once(signal, async () => {
      await killChildProcessTree(child, signal)
      process.exit(signal === 'SIGINT' ? 130 : 143)
    })
  }

  child.on('close', (code) => {
    process.exitCode = code || 0
  })
}
