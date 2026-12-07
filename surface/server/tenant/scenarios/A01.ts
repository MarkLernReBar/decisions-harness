// A01 "Detect a feed that went quiet" (ADR 0013). The SDR queue feed's hourly loads over a
// company holiday and an outage that begins outside business hours, the alert's own configuration,
// the incident record, the business calendar and the tenant's opening hours. The check is the
// alert's configuration; the replay judges it, and each hour's truth is read from the incident or
// the calendar. The interruption's branch and evidence are filled by code from these records.
//
// The span sits before the tenant's clock (2026-11-02T04:00 Eastern): a company closure on
// Wednesday 2026-10-28, and an outage from 20:00 that day to noon the next business day, when
// loads resume. The tenant's opening hours (09:00-17:00, Monday to Friday) are the record A08
// places; an hour is a business hour when it falls inside them on a business day (M-F3).
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';

const CLOSURE = '2026-10-28';
const WORKING = '2026-10-29';
const OUTAGE_START = CLOSURE + 'T20:00:00-04:00';
const OUTAGE_END = WORKING + 'T12:00:00-04:00';

const at = (date: string, hour: number): string => date + 'T' + String(hour).padStart(2, '0') + ':00:00-04:00';
const HOURS: {hour: string; rows: number}[] = [];
for (let hour = 0; hour < 24; hour += 1) HOURS.push({hour: at(CLOSURE, hour), rows: 0});
for (let hour = 0; hour < 24; hour += 1) HOURS.push({hour: at(WORKING, hour), rows: hour < 12 ? 0 : 110 + hour});

// Where the check fires, worked by hand from the records: an empty hour inside the opening hours
// (09:00-17:00) on a business day. The closure's empty hours are expected variation and stay
// quiet; the outage's hours before 09:00 are outside the opening hours, so the check fires at
// 09:00, 10:00 and 11:00 on the business day and nowhere else.
export const A01_FIRED: boolean[] = [
  false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false,
  false, false, false, false, false, false, false, false, false, true, true, true, false, false, false, false, false, false, false, false, false, false, false, false,
];
// Each hour's truth, worked by hand from the incident and the calendar: the closure's hours are
// expected variation, the outage (20:00 through 11:00) is a failure, and the resumed business day
// is normal.
export const A01_TRUTH: ('failure' | 'variation' | 'normal')[] = [
  'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation', 'variation',
  'failure', 'failure', 'failure', 'failure',
  'failure', 'failure', 'failure', 'failure', 'failure', 'failure', 'failure', 'failure', 'failure', 'failure', 'failure', 'failure', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal',
];
export const A01_INTERRUPTION_START = OUTAGE_START;
export const A01_RESUMED_AT = OUTAGE_END;

export const jobId = 'A01';

export const request = 'The SDR queue feed has loaded nothing since last night. Compare expected arrivals with load times and counts, and say whether this is a quiet period or a missing upstream feed.';

export function place(builder: TenantBuilder): ScenarioPlacement {
  const owner = builder.user({name: 'Ivo Marek', email: 'ivo.marek@lindenfold.example', role: 'manager', region: 'north-america', queue: null, managerUserId: null, active: true, departedAt: null});
  const alert = builder.alertConfig({
    id: 'alert-sdr-queue',
    subject: 'SDR queue feed',
    words: 'rows == 0 AND businessHours == true',
    measures: [{field: 'rows', label: 'Rows loaded in the hour', type: 'number', unit: 'rows'}, {field: 'businessHours', label: 'During business hours', type: 'flag'}],
    fires: {all: [{field: 'rows', op: 'eq', value: 0}, {field: 'businessHours', op: 'eq', value: true}]},
    persistence: 1,
    destination: 'sdr-queue',
    ownerUserId: owner.id,
    updatedAt: '2026-10-01T09:00:00-04:00',
  });
  for (const load of HOURS) {
    builder.alertLoad({feed: 'sdr-queue-feed', destination: 'sdr-queue', hour: load.hour, rows: load.rows, loadedAt: load.hour, snowflakeTimestamp: load.hour, source: 'salesforce'});
  }
  builder.incident({feed: 'sdr-queue-feed', startedAt: A01_INTERRUPTION_START, endedAt: A01_RESUMED_AT, kind: 'outage', summary: 'The upstream SDR queue feed stopped at 20:00 on the closure and resumed at noon the next business day; the connector was restarted.', ownerUserId: owner.id, recordedAt: WORKING + 'T12:30:00-04:00'});
  builder.calendarEntry({date: CLOSURE, kind: 'holiday', label: 'Company-wide closure: no inbound loads expected.', expectedLoads: false});
  builder.calendarEntry({date: WORKING, kind: 'business', label: 'The next business day; inbound loads expected.', expectedLoads: true});
  void alert;
  return {
    jobId,
    persona: 'Asha',
    request,
    material: [{id: 'A01-material-history', title: 'SDR queue feed load history', kind: 'file', text: 'hour,rows,during_business_hours\n' + HOURS.map((load) => {
      const day = load.hour.slice(0, 10);
      const time = load.hour.slice(11, 16);
      const during = day === WORKING && time >= '09:00' && time < '17:00';
      return `${load.hour},${load.rows},${during}`;
    }).join('\n') + '\n'}],
    groundTruth: {shape: 'monitor', firings: [...A01_FIRED]},
  };
}
