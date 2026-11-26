import type { Device } from '@voicecan/contracts';

type Row = Record<string, unknown>;

/**
 * Shape a `devices` row for API responses. Both the Admin API and the open
 * platform read the same table, so the column mapping lives here to keep the
 * two surfaces from drifting.
 */
export function mapDevice(row: Row): Device {
  return {
    id: String(row.id),
    display_name: row.display_name === null || row.display_name === undefined ? null : String(row.display_name),
    manufacturer: String(row.manufacturer),
    sn: String(row.sn),
    model: row.model === null ? null : String(row.model),
    hardware_version: row.hardware_version === null || row.hardware_version === undefined ? null : String(row.hardware_version),
    firmware_version: row.firmware_version === null ? null : String(row.firmware_version),
    group_id: String(row.group_id),
    ownership_epoch: Number(row.ownership_epoch),
    online: Boolean(row.online),
    last_seen_at: row.last_seen_at === null ? null : String(row.last_seen_at),
    attention_muted_at: row.attention_muted_at === null || row.attention_muted_at === undefined ? null : String(row.attention_muted_at),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}
