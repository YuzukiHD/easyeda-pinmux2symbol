[简体中文](./README.md) | [English](#) | [繁體中文](./README.zh-Hant.md) | [日本語](./README.ja.md) | [Русский](./README.ru.md)

# Pinmux2Symbol

A JLCEDA / EasyEDA Pro extension: it reads a pinmux CSV or XLSX pinout workbook and generates a device and its associated editable schematic symbol in the personal library of the current workspace.

## Usage

1. Install the dependencies and build the extension:

   ```shell
   npm install
   npm run build
   ```

2. Import `build/dist/pinmux2symbol_v1.1.10.eext` in the EasyEDA Pro extension manager.
3. Open the configuration and preview window from the top menu `Pinmux2Symbol -> 从 CSV / XLSX 生成器件和符号` (Generate device and symbol from CSV / XLSX).
4. Pick a CSV or XLSX. For workbooks such as `reference/V821-B2_PINOUT_BGA196_V0.12_Draft_Version.xlsx`, the extension recognises the `Pin Characteristics` and `GPIO Multiplex Function` sheets, merges every ball, group and multiplexing function, and lays out the complete symbol. Adjust the global dimensions, font sizes, line widths and colors; the right-hand pane previews the result in real time using the actual data.
5. Click “生成器件和符号”. The extension creates the personal-library symbol, writes every pin and multiplexing function, then creates a device with the same name and binds it to that symbol.

The first CSV row must contain `Pin Name` and `IO Type`. An optional `PIN` column supplies the package pin number (for example, `D10` or `B5`); all remaining columns are treated as multiplexing function columns. Legacy CSV files without `PIN` continue to use sequential pin numbers. [`reference/pinout.csv`](./reference/pinout.csv) in this repository can be imported directly. XLSX workbooks are detected from headers such as `Ball Name`, `Ball#`, `Type` and `FunctionN`; merged group headings, comma-separated multi-ball rows (expanded to one pin per ball, e.g. GND) and multiplexing data spread across sheets are supported. Power, ground and analog groups without multiplexing data are still emitted as their own Banks.

The generated symbol contains:

- one uniquely numbered PIN per CSV row, using the optional `PIN` column as its package pin number;
- `Pin Name` as the pin name, with `IO Type` mapped to an input, output or bidirectional electrical type;
- `FunctionN` columns shown as separate `MUXN` table columns in their original positions, with empty cells keeping their alignment;
- composite Pin Names split into a `DISABLE` function and the main PIN name;
- Banks such as PA, PB and PC each generated as an independent compact table that keeps only the MUX columns that Bank uses; columns are aligned with blank space and no vertical separators are drawn;
- Bank and MUX table text in bold `Courier New`; pin name and number attributes default to regular `Arial`, `0.08 inch`, and `#A2A2A2`;
- every outline, text anchor, pin and header rule strictly aligned to the 100 mil (2.54 mm) grid;
- one global configuration shared by all Banks, saved automatically inside the extension;
- an editable chip outline, title, and pin number/name attributes;
- a device with the same name, default reference designator `U`, added to the BOM and bound to the generated schematic symbol;
- an optional blank power IO row reserved inside every Bank; off by default, it can be enabled and resized on the configuration page. The reserved area never creates text or pins automatically, and can be edited by hand in EasyEDA after generating.

## Development checks

```shell
npm run lint
npm test
npm run build
```

The source generator lives in [`src/pinmux.ts`](./src/pinmux.ts) and does not depend on the EasyEDA runtime, so CSV parsing and the symbol source structure can be tested on their own.

> Note: a pinmux table only contains pins and multiplexing functions, so the pad size, pitch and outline of a PCB footprint cannot be derived from it; the generated device does not bind a PCB footprint automatically and is not sent to the PCB by default.
