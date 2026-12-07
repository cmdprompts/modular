import { createContext, useContext } from 'react'

export const ServerWorkspaceContext = createContext(null)

export function useServerWorkspace() {
  const context = useContext(ServerWorkspaceContext)
  if (!context) throw new Error('Server workspace context is unavailable.')
  return context
}
