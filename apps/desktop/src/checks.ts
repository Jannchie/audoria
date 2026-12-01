export interface CheckResult {
  name: string
  ok: boolean
  ms: number
  detail: string
}

export interface SelfCheckReport {
  electron: string
  node: string
  abi: string
  platform: string
  packaged: boolean
  results: CheckResult[]
}
