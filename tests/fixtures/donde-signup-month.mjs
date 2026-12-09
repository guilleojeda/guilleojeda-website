// Expected persisted report, based on the provider's Dec 6–8 UTC response.
export const dondeSignupMonth = {
  schemaVersion: 1,
  source: "donde-aprendo-aws",
  month: "2026-12",
  reports: { "verified-signups": {
    scopeId: "9d401b4f5d7fc4bcace1a0e531585517fcda13538a514d6d2529de92eef7ad18",
    timeZone: "UTC",
    startDate: "2026-12-01",
    endDate: "2026-12-08",
    observedAt: "2026-12-09T12:00:00.000Z",
    rows: [
      ...["01", "02", "03", "04", "05", "06"].map((day) => ({
        date: `2026-12-${day}`, language: "unassigned", coverage: "unknown",
        value: null, observedCount: null, observedIntervals: []
      })),
      { date: "2026-12-07", language: "unassigned", coverage: "partial", value: null, observedCount: 2,
        observedIntervals: [{ start: "2026-12-07T14:27:04.454Z", end: "2026-12-08T00:00:00.000Z" }] },
      { date: "2026-12-08", language: "unassigned", coverage: "complete", value: 0,
        observedCount: null, observedIntervals: [] }
    ]
  } }
};
