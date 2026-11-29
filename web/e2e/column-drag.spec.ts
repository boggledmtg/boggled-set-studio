import { expect, test } from "@playwright/test";
import { changeGrid, columnAtTableX, columnDragShift, initialGrid } from "../src/card-columns";

test("column drag slides into the crossed column", () => {
  const ids = ["name", "cost", "type"];
  const widths = [150, 95, 176];
  expect(columnAtTableX(ids, widths, 40, "name")).toBeNull();
  expect(columnAtTableX(ids, widths, 160, "name")).toBe("cost");
  expect(columnAtTableX(ids, widths, 300, "name")).toBe("type");
  expect(columnAtTableX(ids, widths, widths.reduce((sum, width) => sum + width, 0), "name")).toBeNull();

  expect(columnDragShift(ids, widths, "name", null)).toEqual({ name: 0, cost: 0, type: 0 });
  expect(columnDragShift(ids, widths, "name", "cost")).toEqual({ name: 95, cost: -150, type: 0 });
  expect(columnDragShift(ids, widths, "type", "name")).toEqual({ name: 176, cost: 176, type: -245 });

  const grid = { ...initialGrid, visible: ids };
  expect(changeGrid(grid, { kind: "reorder", id: "name", target: "cost" }).visible).toEqual(["cost", "name", "type"]);
  expect(changeGrid(grid, { kind: "reorder", id: "type", target: "name" }).visible).toEqual(["type", "name", "cost"]);
});
