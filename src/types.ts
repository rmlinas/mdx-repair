export interface Edit {
  start: number
  end: number
  text: string
}

export interface Issue {
  message: string
  severity: 'error' | 'warning'
}

export interface RepairResult {
  path: string
  original: string
  repaired: string
  changed: boolean
  written: boolean
  skipped: boolean
  issues: Issue[]
}

export interface PlanContext {
  sourcePath: string
  root: string
  assetsDir: string
  fixImagePrefix: boolean
}
