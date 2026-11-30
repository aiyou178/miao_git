import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ImageDiffPreview,
  imageDiffSides,
} from "../../features/review/ImageDiffPreview";
import type { ReviewDiffBlob, DiffFile } from "../../features/review/types";
const blob: ReviewDiffBlob = {
  side: "new",
  path: "picture.png",
  mediaType: "image/png",
  size: 800,
  dataUrl: "data:image/png;base64,AA==",
};
describe("image diff preview", () => {
  it("keeps a readable image when the other revision is unavailable", () => {
    render(
      <ImageDiffPreview
        sides={["old", "new"]}
        blobs={{ new: blob }}
        errors={{ old: "Old revision unavailable" }}
      />,
    );
    expect(
      screen.getByRole("img", { name: "new version of picture.png" }),
    ).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Old revision unavailable",
    );
  });
  it("supports actual size, click controls, wheel gestures and fit", () => {
    render(<ImageDiffPreview sides={["new"]} blobs={{ new: blob }} />);
    const img = screen.getByRole("img");
    Object.defineProperties(img, {
      naturalWidth: { value: 640 },
      naturalHeight: { value: 480 },
    });
    fireEvent.load(img);
    const viewport = screen.getByLabelText("new image viewport");
    fireEvent.click(
      screen.getByRole("button", { name: "Actual size new image" }),
    );
    expect(viewport).toHaveAttribute("data-zoom", "1");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in new image" }));
    expect(viewport).toHaveAttribute("data-zoom", "1.25");
    fireEvent.wheel(viewport, { ctrlKey: true, deltaY: -10 });
    expect(Number(viewport.getAttribute("data-zoom"))).toBeGreaterThan(1.25);
    fireEvent.click(screen.getByRole("button", { name: "Fit new image" }));
    expect(viewport).toHaveAttribute("data-zoom", "fit");
    expect(screen.getByText("640 × 480")).toBeVisible();
    fireEvent.error(img);
    expect(within(viewport).getByRole("alert")).toHaveTextContent(
      "Image could not be decoded",
    );
  });
  it("only requests sides that exist for added and deleted files", () => {
    for (const [kind, sides] of [
      ["added", ["new"]],
      ["deleted", ["old"]],
      ["modified", ["old", "new"]],
    ] as const) {
      expect(imageDiffSides({ changeKind: kind } as DiffFile)).toEqual(sides);
    }
  });
});
