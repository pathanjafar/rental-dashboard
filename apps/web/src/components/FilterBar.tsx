import { DATE_PRESETS, DATE_PRESET_LABELS, type DatePreset, type PropertyDto } from '@rental/shared'
import { useList } from '../lib/hooks'
import { DateRange, Select } from './ui'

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
    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
      <Select value={value.preset} onChange={(e) => onChange({ ...value, preset: e.target.value as DatePreset })} className="sm:w-40" aria-label="Period">
        {DATE_PRESETS.map((preset) => (
          <option key={preset} value={preset}>
            {DATE_PRESET_LABELS[preset]}
          </option>
        ))}
      </Select>
      <Select value={value.propertyId} onChange={(e) => onChange({ ...value, propertyId: e.target.value })} className="sm:w-52" aria-label="Property">
        <option value="">All properties</option>
        {properties.data?.data.map((property) => (
          <option key={property.id} value={property.id}>
            {property.name}
          </option>
        ))}
      </Select>
      {value.preset === 'custom' && (
        <div className="col-span-2">
          <DateRange from={value.from} to={value.to} onFrom={(from) => onChange({ ...value, from })} onTo={(to) => onChange({ ...value, to })} />
        </div>
      )}
    </div>
  )
}
