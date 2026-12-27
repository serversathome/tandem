// One disk's `smartctl -x --json=c` output, boiled down to what Tandem shows. Used for TrueNAS
// (through its shell) and for Proxmox VE and backup server hosts (through Tandem's SSH key).
export const DISK_RE = /^(sd[a-z]{1,3}|nvme\d+n\d+)$/;

export function digest(name, body) {
  let j;
  try {
    j = JSON.parse(body.slice(body.indexOf('{')));
  } catch {
    return { name, ok: false, error: body.trim().split('\n').slice(0, 2).join(' ').slice(0, 200) || 'No SMART data' };
  }
  const table = (j.ata_smart_attributes && j.ata_smart_attributes.table) || [];
  const rawOf = (id) => { const a = table.find((x) => x.id === id); return a ? a.raw.value : null; };
  const nv = j.nvme_smart_health_information_log || null;
  // `smartctl -x` files the history under "extended"; drives without that log use "standard"
  const testLog = j.ata_smart_self_test_log || {};
  const testRows = [testLog.extended, testLog.standard].map((l) => (l && l.table) || []).find((t) => t.length) || [];
  const tests = testRows.slice(0, 12).map((t) => ({ type: t.type && t.type.string, status: t.status && t.status.string, passed: !!(t.status && t.status.passed), hours: t.lifetime_hours }));
  const nvTests = ((j.nvme_self_test_log || {}).table || []).slice(0, 12).map((t) => ({ type: t.self_test_code && t.self_test_code.string, status: t.self_test_result && t.self_test_result.string, passed: !!(t.self_test_result && t.self_test_result.value === 0), hours: t.power_on_hours }));
  const running = j.ata_smart_data && j.ata_smart_data.self_test && j.ata_smart_data.self_test.status && j.ata_smart_data.self_test.status.remaining_percent;
  return {
    name, ok: true,
    supported: !j.smart_support || j.smart_support.available !== false,
    passed: j.smart_status ? !!j.smart_status.passed : null,
    model: j.model_name, serial: j.serial_number, firmware: j.firmware_version,
    hours: j.power_on_time ? j.power_on_time.hours : null,
    cycles: j.power_cycle_count != null ? j.power_cycle_count : null,
    temp: j.temperature ? j.temperature.current : null,
    realloc: rawOf(5), pending: rawOf(197), uncorr: rawOf(198), crc: rawOf(199),
    nvme: nv ? { used: nv.percentage_used, spare: nv.available_spare, mediaErrors: nv.media_errors, warning: nv.critical_warning } : null,
    testRemaining: running != null ? running : null,
    tests: tests.length ? tests : nvTests,
    attrs: table.map((a) => ({ id: a.id, name: a.name, value: a.value, worst: a.worst, thresh: a.thresh, raw: a.raw.string, rawValue: a.raw.value, prefail: !!(a.flags && a.flags.prefailure), failed: a.when_failed && a.when_failed !== '' ? a.when_failed : null })),
    // the drive's Device Statistics log: a second, standardized set of counters
    stats: (((j.ata_device_statistics || {}).pages) || []).flatMap((p) => (p.table || []).filter((t) => !t.flags || t.flags.valid !== false).map((t) => ({ group: p.name, name: t.name, value: t.value, normalized: !!(t.flags && t.flags.normalized), alarm: !!(t.flags && t.flags.monitored_condition_met) }))),
    link: ((j.sata_phy_event_counters || {}).table || []).map((t) => ({ id: t.id, name: t.name, value: t.value })),
    nvmeLog: nv ? Object.fromEntries(Object.entries(nv).filter(([, v]) => typeof v === 'number')) : null,
    errors: j.ata_smart_error_log ? ((j.ata_smart_error_log.extended || j.ata_smart_error_log.summary || {}).count ?? null) : null,
    about: {
      family: j.model_family || null,
      form: j.form_factor ? j.form_factor.name : null,
      rpm: j.rotation_rate != null ? j.rotation_rate : null,
      speed: j.interface_speed && j.interface_speed.current ? j.interface_speed.current.string : null,
      speedMax: j.interface_speed && j.interface_speed.max ? j.interface_speed.max.string : null,
      sata: j.sata_version ? j.sata_version.string : null,
      sector: j.logical_block_size ? `${j.logical_block_size} / ${j.physical_block_size || j.logical_block_size}` : null,
      tempMin: j.temperature && j.temperature.lifetime_min ? j.temperature.lifetime_min : null,
      tempMax: j.temperature && j.temperature.lifetime_max ? j.temperature.lifetime_max : null,
      tempLimit: j.temperature && j.temperature.op_limit_max ? j.temperature.op_limit_max : null,
    },
  };
}
