import { describe, it, expect } from "vitest";
import { parseCsv, money, sumColumn } from "./zp-money";

describe("zp-money CSV", () => {
  it("parses Zen Planner exports (leading blank line, CRLF, quotes, $ amounts)", () => {
    const csv = '\r\n"First Name","Last Name","Due Date","Amount Due"\r\n"Ana","Ruiz","Dec 1, 2026","$179.00"\r\n"Bo ""B""","Li","Dec 2, 2026","$1,020.50"\r\n';
    const { headers, rows } = parseCsv(csv);
    expect(headers).toEqual(["First Name", "Last Name", "Due Date", "Amount Due"]);
    expect(rows).toHaveLength(2);
    expect(rows[1]["First Name"]).toBe('Bo "B"');
    expect(rows[0]["Due Date"]).toBe("Dec 1, 2026");
    const s = sumColumn({ name: "Unpaid Bills", snapshotDate: "2026-12-07", headers, rows, rowCount: 2 }, /amount due/i);
    expect(s.total).toBe(1199.5);
  });
  it("reads money strings", () => {
    expect(money("$1,234.50")).toBe(1234.5);
    expect(money("($45.00)")).toBe(-45);
    expect(Number.isNaN(money("Dec 1"))).toBe(false); // digits present -> number; headers pick the column
    expect(Number.isNaN(money(""))).toBe(true);
  });
});
