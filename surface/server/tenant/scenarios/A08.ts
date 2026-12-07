// A08 "Make operational alerts actionable" (ADR 0013). The lead feed's hourly loads over a
// company holiday and a real outage, the alert's own configuration, the incident, the business
// calendar and the tenant's opening hours. The current check is replayed as the alert states it;
// the adjusted condition and its persistence are derived in code from the comparison of the
// current check's pages against the incidents and the opening hours (R-F19), and the replay
// judges the derived rule.
//
// The span sits before the tenant's clock (2026-11-02T04:00 Eastern). The loads cover every hour
// of their span, nights included. Whether an hour is inside business hours is read from the
// calendar entry that says the day is a business day and the opening-hours record this scenario
// places: 09:00-17:00, Monday to Friday (M-F3). The runbook exists for its own reasons and is not
// a source of the rule.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';

const HOLIDAY = '2026-10-26';
const WORKING = '2026-10-27';
const OUTAGE_START = WORKING + 'T09:00:00-04:00';
const OUTAGE_END = WORKING + 'T12:00:00-04:00';

const at = (date: string, hour: number): string => date + 'T' + String(hour).padStart(2, '0') + ':00:00-04:00';
const HOURS: {hour: string; rows: number}[] = [];
for (let hour = 0; hour < 24; hour += 1) HOURS.push({hour: at(HOLIDAY, hour), rows: 0});
for (let hour = 0; hour < 24; hour += 1) {
  const inOutage = hour >= 9 && hour < 12;
  HOURS.push({hour: at(WORKING, hour), rows: inOutage ? 0 : 100 + hour});
}

// Where the check fires, worked by hand from the records. The current check fires on any empty
// hour: all twenty-four of the holiday's, and the outage's three (indices 33, 34 and 35, the
// working day's 09:00, 10:00 and 11:00).
export const A08_CURRENT_FIRED: boolean[] = [
  true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true,
  false, false, false, false, false, false, false, false, false, true, true, true, false, false, false, false, false, false, false, false, false, false, false, false,
];
// The adjusted rule the derivation finds for these records: the alert's condition with the
// business-hours condition, and the smallest persistence that fires inside the outage and nowhere
// else. The outage's three hours are all inside the opening hours, so one empty hour is enough:
// the adjusted check fires at 09:00, 10:00 and 11:00 on the working day, and stays quiet on the
// holiday.
export const A08_ADJUSTED_FIRED: boolean[] = [
  false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false,
  false, false, false, false, false, false, false, false, false, true, true, true, false, false, false, false, false, false, false, false, false, false, false, false,
];

export const jobId = 'A08';

export const request = 'The lead feed alert paged on-call twice over the holiday and once for the real outage. Make it fire on outages only.';

export function place(builder: TenantBuilder): ScenarioPlacement {
  // The tenant's opening hours, placed once for the tenant; A01 reads the same record.
  builder.businessHoursRecord({
    id: 'hours-lindenfold',
    timezone: 'America/New_York',
    weekly: [
      {day: 'monday', opens: '09:00', closes: '17:00'},
      {day: 'tuesday', opens: '09:00', closes: '17:00'},
      {day: 'wednesday', opens: '09:00', closes: '17:00'},
      {day: 'thursday', opens: '09:00', closes: '17:00'},
      {day: 'friday', opens: '09:00', closes: '17:00'},
    ],
    updatedAt: '2026-10-01T09:00:00-04:00',
  });
  const alert = builder.alertConfig({
    id: 'alert-lead-feed',
    subject: 'lead feed',
    words: 'rows_loaded == 0',
    measures: [{field: 'rows', label: 'Rows loaded in the hour', type: 'number', unit: 'rows'}, {field: 'businessHours', label: 'During business hours', type: 'flag'}],
    fires: {field: 'rows', op: 'eq', value: 0},
    persistence: 1,
    destination: 'lead-feed',
    ownerUserId: null,
    updatedAt: '2026-10-20T09:00:00-04:00',
  });
  for (const load of HOURS) {
    builder.alertLoad({feed: 'lead-feed', destination: 'lead-feed', hour: load.hour, rows: load.rows, loadedAt: load.hour, snowflakeTimestamp: load.hour, source: 'salesforce'});
  }
  builder.incident({feed: 'lead-feed', startedAt: OUTAGE_START, endedAt: OUTAGE_END, kind: 'outage', summary: 'Upstream lead feed stopped 09:00-12:00 on the working day; fixed by restarting the connector.', ownerUserId: null, recordedAt: WORKING + 'T12:30:00-04:00'});
  builder.calendarEntry({date: HOLIDAY, kind: 'holiday', label: 'Company holiday: offices closed, no inbound loads expected.', expectedLoads: false});
  builder.calendarEntry({date: WORKING, kind: 'business', label: 'Ordinary working day.', expectedLoads: true});
  builder.runbook({alertId: alert.id, title: 'lead feed alert triage', discriminator: 'An empty hour is a real failure only inside business hours; a holiday or a weekend hour with no load is expected.', steps: ['Check the business calendar for the hour.', 'Check the opening hours for the day.', 'If both are a business hour, page the integration owner with the affected work.'], ownerUserId: null, updatedAt: '2026-10-10T09:00:00-04:00'});
  return {
    jobId,
    persona: 'Asha',
    request,
    // The material is written from the same records the engine reads: an hour is inside business
    // hours when its day is a working day and the hour falls inside the tenant's opening hours.
    material: [{id: 'A08-material-history', title: 'lead feed alert history', kind: 'file', text: 'hour,rows,during_business_hours\n' + HOURS.map((load) => {
      const day = load.hour.slice(0, 10);
      const time = load.hour.slice(11, 16);
      const during = day === WORKING && time >= '09:00' && time < '17:00';
      return `${load.hour},${load.rows},${during}`;
    }).join('\n') + '\n'}],
    groundTruth: {shape: 'monitor', firings: [...A08_ADJUSTED_FIRED]},
  };
}
