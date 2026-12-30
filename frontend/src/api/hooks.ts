import { useCallback, useEffect, useRef, useState } from 'react'
import { keepPreviousData, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api, download, query } from './client'
import type {
  AuthStatusOut, BrowseOut, CapacityHistoryOut, CronPreviewOut, DashboardOut, DiffOut, DirectoryIn, DirectoryListOut,
  DirectorySummaryOut, EngineListOut, FavoriteIn, FavoriteListOut, FavoriteOut, FileInspectionIn, FileInspectionOut, FolderHistoryOut,
  GrowthEvaluationOut, GrowthRuleIn, GrowthRuleListOut, GrowthRuleOut,
  PinListOut, ProgressOut, RetainedScanListOut, RetentionPreviewOut, ScanListOut, ScanOut, SettingsIn, SettingsOut, TreeOut,
  VersionOut, VersionStatusOut, WhatsNewOut,
} from './schema.gen'

/** How often screens refresh: every 2 s while a scan is queued or running, otherwise every 30 s. */
export const ACTIVE_REFRESH = 2_000
export const IDLE_REFRESH = 30_000

export const useAuthStatus = () => useQuery({ queryKey: ['auth'], queryFn: () => api<AuthStatusOut>('/auth/status'), staleTime: Infinity })

export const useWhatsNew = () => useQuery({ queryKey: ['whats-new'], queryFn: () => api<WhatsNewOut>('/whats-new'), staleTime: Infinity })

export const useVersion = () => useQuery({ queryKey: ['version'], queryFn: () => api<VersionOut>('/version'), staleTime: Infinity })

export const useVersionStatus = () => useQuery({
  queryKey: ['version-status'],
  queryFn: ({ signal }) => api<VersionStatusOut>('/version/status', 'GET', undefined, signal),
  staleTime: 5 * 60_000,
  refetchInterval: 60 * 60_000,
  retry: false,
})

export function useDirectories(enabled = true) {
  return useQuery({
    queryKey: ['directories'],
    queryFn: () => api<DirectoryListOut>('/directories'),
    enabled,
    refetchInterval: result => (result.state.data?.items.some(item => item.progress) ? ACTIVE_REFRESH : IDLE_REFRESH),
  })
}

/** Progress ticks update Home via Shell. Only new results, readings or settings need this query. */
export function useDashboard(items: DirectorySummaryOut[], settings: SettingsOut) {
  const sources = items.map(({ directory, last_scan, capacity }) => [
    directory.id, directory.updated_at, last_scan?.id, capacity?.measured_at,
  ])
  return useQuery({
    queryKey: ['dashboard', sources, settings.warn_percent, settings.critical_percent,
      settings.capacity_interval_minutes, settings.keep_scans, settings.keep_weeks, settings.keep_months],
    queryFn: ({ signal }) => api<DashboardOut>('/dashboard', 'GET', undefined, signal),
  })
}

export function useOverview(id: number) {
  return useQuery({
    queryKey: ['overview', id],
    queryFn: () => api<DirectorySummaryOut>(`/directories/${id}/overview`),
    refetchInterval: result => (result.state.data?.progress ? ACTIVE_REFRESH : IDLE_REFRESH),
  })
}

export function useTree(id: number, path: string, scan: number | null, enabled: boolean, folder: number | null = null) {
  return useQuery({
    queryKey: ['tree', id, scan, path, folder],
    queryFn: () => api<TreeOut>(`/directories/${id}/tree${query({ path, scan, folder })}`),
    enabled,
    placeholderData: keepPreviousData,
    retry: false,
  })
}

export type FileInspection = { target: FileInspectionIn } & (
  | { status: 'loading' }
  | { status: 'ready'; result: FileInspectionOut }
  | { status: 'error'; error: unknown }
)

/** File names stay out of the query cache. Only a click can start or repeat the read. */
export function useFileInspection(id: number) {
  const [inspection, setInspection] = useState<FileInspection | null>(null)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const close = useCallback(() => {
    request.current?.abort()
    request.current = null
    setInspection(null)
  }, [])

  function inspect(target: FileInspectionIn) {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    setInspection({ target, status: 'loading' })
    void api<FileInspectionOut>(`/directories/${id}/inspect-files`, 'POST', target, signal).then(
      result => { if (!signal.aborted) setInspection({ target, status: 'ready', result }) },
      (error: unknown) => { if (!signal.aborted) setInspection({ target, status: 'error', error }) },
    )
  }
  return { inspection, inspect, close }
}

export function useDiff(id: number, path: string, from: number | null, to: number | null, enabled: boolean, folder: number | null = null) {
  return useQuery({
    queryKey: ['diff', id, from, to, path, folder],
    queryFn: () => api<DiffOut>(`/directories/${id}/diff${query({ path, from, to, folder })}`),
    enabled,
    placeholderData: keepPreviousData,
    retry: false,
  })
}

export const useScans = (id: number, days: number) => useQuery({
  queryKey: ['scans', id, days],
  queryFn: () => api<ScanListOut>(`/directories/${id}/scans${query({ days })}`),
})

/** The map pickers must not inherit the date and row limits of the history chart. */
export const useRetainedScans = (id: number) => useQuery({
  queryKey: ['retained', id],
  queryFn: ({ signal }) => api<RetainedScanListOut>(`/directories/${id}/retained-scans`, 'GET', undefined, signal),
  refetchInterval: IDLE_REFRESH,
})

export const usePins = () => useQuery({
  queryKey: ['pins'],
  queryFn: ({ signal }) => api<PinListOut>('/pins', 'GET', undefined, signal),
  refetchInterval: IDLE_REFRESH,
})

export function useFolderHistory(summary: DirectorySummaryOut, path: string, days: number) {
  const { directory, last_scan, last_attempt } = summary
  // A short scheduled scan can start and finish between polls of the directory.
  return useQuery({
    queryKey: ['folder-history', directory.id, path, days, directory.updated_at, last_scan?.id, last_attempt?.id],
    queryFn: ({ signal }) => api<FolderHistoryOut>(`/directories/${directory.id}/folder-history${query({ path, days })}`, 'GET', undefined, signal),
  })
}

export const useFavorites = (days: number, enabled = true) => useQuery({
  queryKey: ['favorites', days],
  queryFn: ({ signal }) => api<FavoriteListOut>(`/favorites${query({ days })}`, 'GET', undefined, signal),
  enabled,
  refetchInterval: IDLE_REFRESH,
})

export function useChangeFavorite(folder: FavoriteIn) {
  const client = useQueryClient()
  // The explorer and the history can both show a button for the same folder.
  const mutationKey = ['favorite', folder]
  const busy = useIsMutating({ mutationKey }) > 0
  const change = useMutation({
    mutationKey,
    mutationFn: async (favorite: number | null) => favorite === null
      ? api<FavoriteOut>('/favorites', 'POST', folder) : api<void>(`/favorites/${favorite}`, 'DELETE'),
    onSettled: () => Promise.all(['favorites', 'folder-history'].map(key => client.invalidateQueries({ queryKey: [key] }))),
  })
  return { change, busy }
}

export function useCapacityHistory(id: number, days: number) {
  // Observe the menu's existing poll. A scan of a different directory on this volume can
  // provide its newest reading; don't poll a whole year of chart data to find out.
  const measured = useDirectories(false).data?.items.reduce((latest, { directory, capacity }) => {
    if (!capacity || (directory.id !== id && !capacity.shared_with.some(other => other.id === id))) return latest
    return Math.max(latest, Date.parse(capacity.measured_at))
  }, 0)
  return useQuery({
    queryKey: ['capacity', id, days, measured],
    queryFn: () => api<CapacityHistoryOut>(`/directories/${id}/capacity${query({ days })}`),
    placeholderData: (previous, query) => query?.queryKey[1] === id && query.queryKey[2] === days ? previous : undefined,
  })
}

export const useEngines = () => useQuery({ queryKey: ['engines'], queryFn: () => api<EngineListOut>('/engines'), staleTime: 60_000 })

export const useSettings = () => useQuery({ queryKey: ['settings'], queryFn: () => api<SettingsOut>('/settings') })

export const useGrowthRules = () => useQuery({
  queryKey: ['growth-rules'],
  queryFn: () => api<GrowthRuleListOut>('/growth-rules'),
  refetchInterval: IDLE_REFRESH,
})

export const useGrowthPreview = (rule: GrowthRuleIn, summary: DirectorySummaryOut) => useQuery({
  queryKey: ['growth-preview', rule, summary.directory.updated_at, (summary.last_attempt ?? summary.last_scan)?.id],
  queryFn: ({ signal }) => api<GrowthEvaluationOut>('/growth-rules/preview', 'POST', rule, signal),
  retry: false,
})

type RuleChange = { id: number | null; rule: GrowthRuleIn } | { id: number; rule: null }

export function useChangeGrowthRule() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, rule }: RuleChange) => {
      if (!rule) return api<void>(`/growth-rules/${id}`, 'DELETE')
      return id === null ? api<GrowthRuleOut>('/growth-rules', 'POST', rule)
        : api<GrowthRuleOut>(`/growth-rules/${id}`, 'PUT', rule)
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['growth-rules'] }),
  })
}

export const useBrowse = (path: string | null) => useQuery({
  queryKey: ['browse', path],
  queryFn: () => api<BrowseOut>(`/browse${query({ path })}`),
  placeholderData: keepPreviousData,
  retry: false,
})

export const useCronPreview = (expression: string | null) => useQuery({
  queryKey: ['cron', expression],
  queryFn: () => api<CronPreviewOut>(`/cron/preview${query({ expression })}`),
  enabled: Boolean(expression),
  retry: false,
  staleTime: 60_000,
})

const DIRECTORY_QUERIES = ['overview', 'retained', 'tree', 'diff', 'scans', 'capacity', 'folder-history']

/** Refreshes everything that shows a directory after it changed or a scan finished. */
export function useRefreshDirectory() {
  const client = useQueryClient()
  return useCallback(async (id?: number) => {
    await client.invalidateQueries({ queryKey: ['directories'] })
    await client.invalidateQueries({ queryKey: ['growth-rules'] })
    await client.invalidateQueries({ queryKey: ['favorites'] })
    if (id === undefined) return
    for (const key of DIRECTORY_QUERIES) await client.invalidateQueries({ queryKey: [key, id] })
  }, [client])
}

export function useScanNow() {
  const refresh = useRefreshDirectory()
  return useMutation({
    mutationFn: (id: number) => api<ProgressOut>(`/directories/${id}/scan`, 'POST'),
    onSuccess: (_, id) => refresh(id),
  })
}

export function useCancelScan() {
  const refresh = useRefreshDirectory()
  return useMutation({
    mutationFn: (scan: { id: number; directory: number }) => api<ScanOut>(`/scans/${scan.id}/cancel`, 'POST'),
    onSuccess: (_, scan) => refresh(scan.directory),
  })
}

/** Downloads a scan's log file; a log that expired meanwhile refreshes the scans on screen. */
export function useDownloadLog() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (scan: number) => download(`/scans/${scan}/log`),
    onError: async () => {
      for (const key of ['scans', 'overview']) await client.invalidateQueries({ queryKey: [key] })
    },
  })
}

export function useSaveDirectory() {
  const refresh = useRefreshDirectory()
  return useMutation({
    mutationFn: ({ id, body }: { id: number | null; body: DirectoryIn }) =>
      id === null ? api<DirectorySummaryOut>('/directories', 'POST', body) : api<DirectorySummaryOut>(`/directories/${id}`, 'PUT', body),
    onSuccess: result => refresh(result.directory.id),
  })
}

export function useDeleteDirectory() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => api<void>(`/directories/${id}`, 'DELETE'),
    onSuccess: async (_, id) => {
      for (const key of DIRECTORY_QUERIES) client.removeQueries({ queryKey: [key, id] })
      await client.invalidateQueries({ queryKey: ['pins'] })
      await client.invalidateQueries({ queryKey: ['favorites'] })
      await client.invalidateQueries({ queryKey: ['growth-rules'] })
      await client.invalidateQueries({ queryKey: ['directories'] })
    },
  })
}

export function useOrderDirectories() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (ids: number[]) => api<DirectoryListOut>('/directories/order', 'PUT', { ids }),
    onSuccess: result => client.setQueryData(['directories'], result),
  })
}

export function usePinScan() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, name }: { id: number; name: string }) => api<ScanOut>(`/scans/${id}/pin`, 'PUT', { name }),
    onSettled: () => Promise.all(['pins', 'retained', 'scans', 'overview', 'directories', 'tree', 'diff']
      .map(key => client.invalidateQueries({ queryKey: [key] }))),
  })
}

type RetentionRequest = { target: SettingsIn | number; confirmation?: string | null }

/** A settings save or an unpin. Only the exact change previewed by the server can discard maps. */
export function useRetentionChange(onSaved: () => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ target, confirmation }: RetentionRequest) => {
      const preview = () => typeof target === 'number'
        ? api<RetentionPreviewOut>(`/scans/${target}/unpin-preview`)
        : api<RetentionPreviewOut>('/settings/preview', 'POST', target)
      if (!confirmation) {
        const impact = await preview()
        if (impact.count) return { impact, stale: false }
      }
      try {
        if (typeof target === 'number') {
          await api<void>(`/scans/${target}/pin${query({ confirmation })}`, 'DELETE')
          return { settings: null }
        }
        return { settings: await api<SettingsOut>(`/settings${query({ confirmation })}`, 'PUT', target) }
      } catch (error) {
        if (error instanceof ApiError && error.code === 'retention_confirmation_required') {
          const impact = await preview()
          if (impact.count) return { impact, stale: true }
        }
        throw error
      }
    },
    onSuccess: async result => {
      if (result.impact) return
      const old = client.getQueryData<SettingsOut>(['settings'])
      const saved = result.settings
      const refresh = ['capacity', 'growth-rules', 'growth-preview']
      if (!saved || !old || saved.keep_scans !== old.keep_scans
        || saved.keep_weeks !== old.keep_weeks || saved.keep_months !== old.keep_months) {
        refresh.push('scans', 'retained', 'pins', 'tree', 'diff', 'folder-history', 'favorites', 'dashboard', 'directories', 'overview')
      }
      if (saved) client.setQueryData(['settings'], saved)
      await Promise.all(refresh.map(key => client.invalidateQueries({ queryKey: [key] })))
      onSaved()
    },
  })
}
