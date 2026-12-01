// Messages between the main process and the embedded API (api/src/desktop.ts,
// which checks them by hand: it is type-checked with the api, not here).

/** Sent once the API listens; the port is chosen by the system at each launch. */
export interface ServerReady {
  type: 'ready'
  port: number
}

export type ServerMessage = ServerReady

/** Asks the API to finish the task in hand and exit. */
export interface ServerStop {
  type: 'stop'
}
