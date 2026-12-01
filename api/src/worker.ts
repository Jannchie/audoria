import process from 'node:process'
import { initRuntimeDb } from './db/runtime.js'
import { startWorker } from './importWorker.js'

try {
  initRuntimeDb()
  await startWorker()
}
catch (error) {
  console.error(error)
  process.exitCode = 1
}
