import type { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { env } from 'node:process'

/**
 * Runs ffmpeg or ffprobe to its end. Rejects when the tool is not installed or
 * exits with a failure, with what it wrote to stderr as the message.
 *
 * `onStdout` is given the tool's output as it arrives; without it the output
 * is discarded. Nothing is fed to the tool: stdin is closed, so ffmpeg cannot
 * sit waiting for a key press.
 */
export async function runMediaTool(
  tool: 'ffmpeg' | 'ffprobe',
  args: string[],
  onStdout?: (chunk: Buffer) => void,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    // A host that ships its own binaries (the desktop app) points at them here.
    const command = (tool === 'ffmpeg' ? env.FFMPEG_PATH : env.FFPROBE_PATH) || tool
    const proc = spawn(command, args, { stdio: ['ignore', onStdout ? 'pipe' : 'ignore', 'pipe'] })
    let stderr = ''
    if (onStdout) {
      proc.stdout?.on('data', onStdout)
    }
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (code === 0) {
        resolve()
      }
      else {
        reject(new Error(stderr.trim() || `${tool} exited with code ${code}`))
      }
    })
  })
}
