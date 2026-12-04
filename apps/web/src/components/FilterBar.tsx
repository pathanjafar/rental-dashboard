import { DATE_PRESETS, DATE_PRESET_LABELS, type DatePreset, type PropertyDto } from '@rental/shared'
import { useList } from '../lib/hooks'
import { Input, Select } from './ui'

export interface ReportFilterState {
  preset: DatePreset
  from: string
  to: string
  propertyId: string
}

export const DEFAULT_FILTER: ReportFilterState = { preset: 'this_month', from: '', to: '', propertyId: '' }

/** The query the API expects. A custom range is sent only once both ends are chosen. */
export function filterQuery(state: ReportFilterState): Record<string, string> | null {
  if (state.preset === 'custom' && (!state.from || !state.to || state.from > state.to)) return null
  return {
    preset: state.preset,
    ...(state.preset === 'custom' ? { from: state.from, to: state.to } : {}),
    ...(state.propertyId ? { propertyId: state.propertyId } : {}),
  }
}

/** Date range and property, in one row above whatever they filter. */
export function FilterBar({ value, onChange }: { value: ReportFilterState; onChange: (next: ReportFilterState) => void }) {
  const properties = useList<PropertyDto>('/properties', { pageSize: 100 })
  return (
    <div className="mb-4 flex flex-wrap items-end gap-2">
      <label className="text-[13px] text-ink-2">
        <span className="mb-1 block font-medium">Period</span>
        <Select value={value.preset} onChange={(e) => onChange({ ...value, preset: e.target.value as DatePreset })} className="w-40">
          {DATE_PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {DATE_PRESET_LABELS[preset]}
            </option>
          ))}
        </Select>
      </label>
      {value.preset === 'custom' && (
        <>
          <label className="text-[13px] text-ink-2">
            <span className="mb-1 block font-medium">From</span>
            <Input type="date" value={value.from} max={value.to || undefined} onChange={(e) => onChange({ ...value, from: e.target.value })} className="w-40" />
          </label>
          <label className="text-[13px] text-ink-2">
            <span className="mb-1 block font-medium">To</span>
            <Input type="date" value={value.to} min={value.from || undefined} onChange={(e) => onChange({ ...value, to: e.target.value })} className="w-40" />
          </label>
        </>
      )}
      <label className="text-[13px] text-ink-2">
        <span className="mb-1 block font-medium">Property</span>
        <Select value={value.propertyId} onChange={(e) => onChange({ ...value, propertyId: e.target.value })} className="w-52">
          <option value="">All properties</option>
          {properties.data?.data.map((property) => (
            <option key={property.id} value={property.id}>
              {property.name}
            </option>
          ))}
        </Select>
      </label>
    </div>
  )
}
