# Afterframe.js logo

The three sloping shapes in the Afterframe.js mark come from [Spectrum atlas](../charts.md). Their colours follow the chart from deep blue through cyan to mint. The angled dot on the **j** repeats the cut of the tallest shape.

| Asset | Use |
| --- | --- |
| [Logo for light backgrounds](afterframe-light.svg) | Dark lettering for white and light surfaces |
| [Logo for dark backgrounds](afterframe-dark.svg) | Light lettering for dark surfaces |
| [Square mark](mark.svg) | Favicons and small spaces where the name is already visible |

All three SVGs have transparent backgrounds. The lettering is drawn with paths, so the files work without installing a font.

For a page that follows the viewer’s theme, copy the two logo files beside the page and use a picture element.

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="afterframe-dark.svg">
  <img src="afterframe-light.svg" width="280" alt="Afterframe.js">
</picture>
```

For a fixed background, choose the corresponding file directly. Keep the original proportions when resizing.
