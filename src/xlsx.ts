import type { PinmuxRow, PinmuxTable } from './pinmux.js';
import JSZip from 'jszip';

export interface XlsxSheet {
	name: string;
	rows: Array<Array<string>>;
}

export interface XlsxWorkbook {
	sheets: Array<XlsxSheet>;
}

export type XlsxBinaryInput = ArrayBuffer | Uint8Array | Blob;

interface HeaderMatch {
	pinName: number;
	ball?: number;
	ioType?: number;
	group?: number;
	functions: Array<FunctionColumn>;
}

interface FunctionColumn {
	index: number;
	header: string;
	number: number;
}

interface MuxRow {
	pinName: string;
	ioType: string;
	muxValues: Array<string>;
	bank?: string;
}

const XML_ENTITIES: Record<string, string> = {
	amp: '&',
	apos: '\'',
	gt: '>',
	lt: '<',
	quot: '"',
};

const PIN_NAME_ALIASES = ['ball name', 'pin name', 'signal name', 'name'];
const BALL_ALIASES = ['ball', 'ball number', 'ball no', 'pin number', 'pin no', 'pin', 'pad'];
const IO_TYPE_ALIASES = ['type', 'io type', 'i/o type', 'direction'];
const GROUP_ALIASES = ['gpio groups', 'gpio group', 'group', 'bank', 'port'];
const FUNCTION_HEADER_PATTERN = /^(?:function|mux|af|alt)[\s_-]*(\d+)$/i;

function decodeXml(value: string): string {
	return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
		if (entity.startsWith('#')) {
			const code = entity[1]?.toLowerCase() === 'x'
				? Number.parseInt(entity.slice(2), 16)
				: Number.parseInt(entity.slice(1), 10);
			return Number.isFinite(code) ? String.fromCodePoint(code) : match;
		}
		return XML_ENTITIES[entity.toLowerCase()] ?? match;
	});
}

function readAttribute(attributes: string, name: string): string | undefined {
	const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const pattern = new RegExp(`(?:^|\\s)${escapedName}\\s*=\\s*"([^"]*)"`, 'i');
	const match = pattern.exec(attributes);
	return match ? decodeXml(match[1]) : undefined;
}

function collectMatches(pattern: RegExp, input: string): Array<RegExpExecArray> {
	const matches: Array<RegExpExecArray> = [];
	for (let match = pattern.exec(input); match; match = pattern.exec(input)) {
		matches.push(match);
	}
	return matches;
}

function eachMatch(pattern: RegExp, input: string, callback: (match: RegExpExecArray) => void): void {
	for (const match of collectMatches(pattern, input)) {
		callback(match);
	}
}

function extractTextRuns(xml: string): string {
	const parts: Array<string> = [];
	eachMatch(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g, xml, (match) => {
		parts.push(decodeXml(match[1]));
	});
	return parts.join('');
}

function parseSharedStrings(xml: string): Array<string> {
	const strings: Array<string> = [];
	eachMatch(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g, xml, (match) => {
		strings.push(extractTextRuns(match[1]));
	});
	return strings;
}

function parseRelationships(xml: string): Map<string, string> {
	const relationships = new Map<string, string>();
	eachMatch(/<(?:\w+:)?Relationship\b([^>]*)>/g, xml, (match) => {
		const id = readAttribute(match[1], 'Id');
		const target = readAttribute(match[1], 'Target');
		if (id && target) {
			relationships.set(id, target);
		}
	});
	return relationships;
}

function columnIndex(reference: string): number {
	const letters = /^([A-Z]+)/i.exec(reference)?.[1]?.toUpperCase() ?? '';
	let index = 0;
	for (const letter of letters) {
		index = index * 26 + (letter.charCodeAt(0) - 64);
	}
	return index - 1;
}

function parseCellReference(reference: string): { row: number; column: number } | undefined {
	const match = /^([A-Z]+)(\d+)$/i.exec(reference.trim());
	if (!match) {
		return undefined;
	}
	return {
		row: Number.parseInt(match[2], 10) - 1,
		column: columnIndex(match[1]),
	};
}

function cellValue(attributes: string, inner: string, sharedStrings: Array<string>): string {
	const type = readAttribute(attributes, 't') ?? 'n';
	if (type === 'inlineStr') {
		return extractTextRuns(inner);
	}
	const valueMatch = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner);
	if (!valueMatch) {
		return '';
	}
	const raw = decodeXml(valueMatch[1]);
	if (type === 's') {
		const index = Number.parseInt(raw, 10);
		return sharedStrings[index] ?? '';
	}
	if (type === 'b') {
		return raw === '1' ? 'TRUE' : 'FALSE';
	}
	return raw;
}

function parseWorksheet(xml: string, sharedStrings: Array<string>): Array<Array<string>> {
	const sparseRows: Array<Array<string>> = [];
	const rowPattern = /<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>|<(?:\w+:)?row\b([^>]*)\/>/g;
	let nextRowIndex = 0;

	eachMatch(rowPattern, xml, (rowMatch) => {
		const rowAttributes = rowMatch[1] ?? rowMatch[3] ?? '';
		const rowInner = rowMatch[2] ?? '';
		const rowReference = readAttribute(rowAttributes, 'r');
		const parsedRow = rowReference ? Number.parseInt(rowReference, 10) - 1 : nextRowIndex;
		const rowIndex = Number.isFinite(parsedRow) && parsedRow >= 0 ? parsedRow : nextRowIndex;
		nextRowIndex = rowIndex + 1;
		const targetRow = sparseRows[rowIndex] ?? [];
		sparseRows[rowIndex] = targetRow;

		const cellPattern = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
		let nextColumn = 0;
		eachMatch(cellPattern, rowInner, (cellMatch) => {
			const cellAttributes = cellMatch[1] ?? '';
			const cellInner = cellMatch[2] ?? '';
			const cellReference = readAttribute(cellAttributes, 'r');
			const column = cellReference ? columnIndex(cellReference) : nextColumn;
			if (column < 0) {
				return;
			}
			nextColumn = column + 1;
			const value = cellValue(cellAttributes, cellInner, sharedStrings);
			if (value !== '') {
				targetRow[column] = value;
			}
		});
	});

	eachMatch(/<(?:\w+:)?mergeCell\b([^>]*)>/g, xml, (mergeMatch) => {
		const reference = readAttribute(mergeMatch[1], 'ref') ?? '';
		const [startReference, endReference] = reference.split(':');
		const start = parseCellReference(startReference ?? '');
		const end = parseCellReference(endReference ?? startReference ?? '');
		if (!start || !end) {
			return;
		}
		const anchor = sparseRows[start.row]?.[start.column];
		if (anchor === undefined || anchor === '') {
			return;
		}
		for (let rowIndex = start.row; rowIndex <= end.row; rowIndex++) {
			const targetRow = sparseRows[rowIndex] ?? [];
			sparseRows[rowIndex] = targetRow;
			for (let column = start.column; column <= end.column; column++) {
				if (targetRow[column] === undefined || targetRow[column] === '') {
					targetRow[column] = anchor;
				}
			}
		}
	});

	return Array.from({ length: sparseRows.length }, (_, rowIndex) => {
		const row = sparseRows[rowIndex] ?? [];
		return Array.from({ length: row.length }, (_, column) => row[column] ?? '');
	});
}

function isBinaryLike(data: unknown): boolean {
	if (!data) {
		return false;
	}
	if (data instanceof Uint8Array || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
		return true;
	}
	const tag = Object.prototype.toString.call(data);
	return (tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]')
		&& typeof (data as ArrayBufferLike).byteLength === 'number';
}

function normalizeBinaryInput(data: unknown): Uint8Array {
	if (!isBinaryLike(data)) {
		throw new Error('XLSX 文件内容不是有效的二进制数据。');
	}
	let view: Uint8Array;
	if (data instanceof Uint8Array) {
		view = data;
	}
	else if (ArrayBuffer.isView(data)) {
		const arrayView = data as ArrayBufferView;
		view = new Uint8Array(arrayView.buffer as ArrayBuffer, arrayView.byteOffset, arrayView.byteLength);
	}
	else {
		// Constructing the view in this realm also handles ArrayBuffers returned
		// from another realm (e.g. EasyEDA's host File implementation), which
		// fail JSZip's `instanceof ArrayBuffer` check when passed directly.
		view = new Uint8Array(data as ArrayBuffer);
	}
	const copy = new Uint8Array(view.byteLength);
	copy.set(view);
	return copy;
}

function readBlobWithFileReader(blob: Blob): Promise<ArrayBuffer> {
	return new Promise<ArrayBuffer>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (isBinaryLike(reader.result)) {
				const result = reader.result as ArrayBuffer;
				resolve(result);
			}
			else {
				reject(new Error('无法读取 XLSX 文件内容。'));
			}
		};
		reader.onerror = () => {
			reject(reader.error ?? new Error('无法读取 XLSX 文件内容。'));
		};
		reader.readAsArrayBuffer(blob);
	});
}

async function readXlsxInput(data: unknown): Promise<Uint8Array> {
	if (isBinaryLike(data)) {
		return normalizeBinaryInput(data);
	}
	const candidate = data as { arrayBuffer?: () => Promise<unknown> } | undefined;
	if (candidate && typeof candidate.arrayBuffer === 'function') {
		try {
			const buffer = await candidate.arrayBuffer();
			if (isBinaryLike(buffer)) {
				return normalizeBinaryInput(buffer);
			}
		}
		catch {
			// Fall through to FileReader/Response for host-provided File wrappers.
		}
	}
	const tag = Object.prototype.toString.call(data);
	const isBlobLike = tag === '[object File]' || tag === '[object Blob]'
		|| (typeof Blob !== 'undefined' && data instanceof Blob);
	if (typeof FileReader !== 'undefined' && isBlobLike) {
		try {
			return normalizeBinaryInput(await readBlobWithFileReader(data as Blob));
		}
		catch {
			// Fall through to Response as a last resort.
		}
	}
	if (typeof Response !== 'undefined' && data) {
		try {
			return normalizeBinaryInput(await new Response(data as BodyInit).arrayBuffer());
		}
		catch {
			// Report a concise error below.
		}
	}
	throw new Error('无法以二进制方式读取 XLSX 文件，请确认选择的是有效的 .xlsx 文件。');
}

/** Read an OOXML workbook into plain sheet grids without depending on browser DOM APIs. */
export async function readXlsxWorkbook(data: XlsxBinaryInput): Promise<XlsxWorkbook> {
	const zip = await JSZip.loadAsync(await readXlsxInput(data));
	const readText = async (path: string): Promise<string | undefined> => {
		const file = zip.file(path);
		return file ? await file.async('string') : undefined;
	};

	const workbookXml = await readText('xl/workbook.xml');
	if (!workbookXml) {
		throw new Error('XLSX 文件缺少 xl/workbook.xml。');
	}
	const relationships = parseRelationships(await readText('xl/_rels/workbook.xml.rels') ?? '');
	const sharedStringsXml = await readText('xl/sharedStrings.xml');
	const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];

	const sheets: Array<XlsxSheet> = [];
	let sheetIndex = 0;
	for (const sheetMatch of collectMatches(/<(?:\w+:)?sheet\b([^>]*)>/g, workbookXml)) {
		const attributes = sheetMatch[1] ?? '';
		const name = readAttribute(attributes, 'name') ?? `Sheet${sheetIndex + 1}`;
		const relationshipId = readAttribute(attributes, 'r:id') ?? readAttribute(attributes, 'id');
		const target = relationshipId ? relationships.get(relationshipId) : undefined;
		let path = `xl/worksheets/sheet${sheetIndex + 1}.xml`;
		if (target) {
			const normalized = target.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
			path = normalized.startsWith('xl/') ? normalized : `xl/${normalized}`;
		}
		const xml = await readText(path);
		if (xml) {
			sheets.push({ name, rows: parseWorksheet(xml, sharedStrings) });
		}
		sheetIndex++;
	}

	if (sheets.length === 0) {
		throw new Error('XLSX 文件中没有可读取的工作表。');
	}
	return { sheets };
}

function trimCell(value: string | undefined): string {
	return (value ?? '').replace(/\r\n?/g, '\n').trim();
}

function normalizeHeader(value: string): string {
	return value
		.replace(/\[\d+\]/g, '')
		.trim()
		.toLowerCase()
		.replace(/#/g, '')
		.replace(/[\s_-]+/g, ' ')
		.trim();
}

function findColumn(headers: Array<string>, aliases: Array<string>): number {
	return headers.findIndex(header => aliases.includes(header));
}

function findHeader(rows: Array<Array<string>>, predicate: (match: HeaderMatch) => boolean): { rowIndex: number; match: HeaderMatch } | undefined {
	for (let rowIndex = 0; rowIndex < Math.min(rows.length, 50); rowIndex++) {
		const headers = (rows[rowIndex] ?? []).map(normalizeHeader);
		const pinName = findColumn(headers, PIN_NAME_ALIASES);
		if (pinName < 0) {
			continue;
		}
		const ball = findColumn(headers, BALL_ALIASES);
		const ioType = findColumn(headers, IO_TYPE_ALIASES);
		const group = findColumn(headers, GROUP_ALIASES);
		const functions: Array<FunctionColumn> = [];
		for (const [index, header] of headers.entries()) {
			const functionMatch = FUNCTION_HEADER_PATTERN.exec(header);
			if (!functionMatch) {
				continue;
			}
			functions.push({
				index,
				header: (rows[rowIndex]?.[index] ?? header).replace(/\[\d+\]/g, '').trim(),
				number: Number.parseInt(functionMatch[1], 10),
			});
		}
		const match: HeaderMatch = {
			pinName,
			ball: ball >= 0 ? ball : undefined,
			ioType: ioType >= 0 ? ioType : undefined,
			group: group >= 0 ? group : undefined,
			functions,
		};
		if (predicate(match)) {
			return { rowIndex, match };
		}
	}
	return undefined;
}

function stripPinFootnotes(value: string): string {
	return value.replace(/\[\d+\]/g, '').replace(/\s+/g, ' ').trim();
}

function normalizeBankName(value: string): string {
	const cleaned = stripPinFootnotes(value).replace(/\s+/g, ' ').trim();
	const port = /^Port\s+(\w+)$/i.exec(cleaned);
	return (port ? `P${port[1]}` : cleaned).toUpperCase();
}

function isFootnoteText(value: string): boolean {
	const trimmed = value.trim();
	return /^\[\d+\]/.test(trimmed)
		|| /^\(\d+\)/.test(trimmed)
		|| /^notes?\s*:/i.test(trimmed);
}

function cleanSignalValue(value: string | undefined): string {
	const lines = trimCell(value).split('\n').map(line => line.trim()).filter(Boolean);
	let result = '';
	for (const line of lines) {
		if (result && !result.endsWith('/') && !line.startsWith('/')) {
			result += ' ';
		}
		result += line;
	}
	return result.replace(/\s+/g, ' ').trim();
}

function splitBallNumbers(value: string): Array<string> {
	return value
		.split(/[,;，；\s]+/)
		.map(item => item.trim())
		.filter(Boolean);
}

function pinMatchKey(pinName: string): string {
	const cleaned = stripPinFootnotes(pinName);
	const parts = cleaned.split('/').map(part => part.trim()).filter(Boolean);
	return (parts.at(-1) ?? cleaned).toUpperCase();
}

function parseMuxSheet(sheet: XlsxSheet, headerRowIndex: number, match: HeaderMatch): Array<MuxRow> {
	const rows: Array<MuxRow> = [];
	const functionColumns = match.functions;

	for (let rowIndex = headerRowIndex + 1; rowIndex < sheet.rows.length; rowIndex++) {
		const row = sheet.rows[rowIndex] ?? [];
		const firstText = row.find(cell => cell.trim().length > 0)?.trim() ?? '';
		if (isFootnoteText(firstText)) {
			break;
		}
		const rawPinName = trimCell(row[match.pinName]);
		if (!rawPinName) {
			continue;
		}
		const pinName = stripPinFootnotes(rawPinName);
		if (!pinName) {
			continue;
		}
		const muxValues = functionColumns.map(column => cleanSignalValue(row[column.index]));
		const groupText = match.group !== undefined ? trimCell(row[match.group]) : '';
		const ioType = match.ioType !== undefined ? trimCell(row[match.ioType]) : '';
		rows.push({
			pinName,
			ioType,
			muxValues,
			bank: groupText ? normalizeBankName(groupText) : undefined,
		});
	}
	return rows;
}

function parseCharacteristicsSheet(sheet: XlsxSheet, headerRowIndex: number, match: HeaderMatch): Array<PinmuxRow> {
	const rows: Array<PinmuxRow> = [];
	const ballIndex = match.ball ?? -1;
	const ioTypeIndex = match.ioType ?? -1;
	let currentBank: string | undefined;
	let ordinal = 0;

	for (let rowIndex = headerRowIndex + 1; rowIndex < sheet.rows.length; rowIndex++) {
		const row = sheet.rows[rowIndex] ?? [];
		const values = row.map(cell => trimCell(cell)).filter(Boolean);
		if (values.length === 0) {
			continue;
		}
		const firstText = values[0];
		if (isFootnoteText(firstText)) {
			break;
		}
		const distinctValues = [...new Set(values)];
		// Section headings are merged across the whole row, so every filled cell
		// carries the same Bank/group title after merge expansion.
		if (distinctValues.length === 1) {
			currentBank = normalizeBankName(distinctValues[0]);
			continue;
		}
		const rawPinName = trimCell(row[match.pinName]);
		const ballText = ballIndex >= 0 ? trimCell(row[ballIndex]) : '';
		if (!rawPinName) {
			const heading = match.group !== undefined ? trimCell(row[match.group]) : firstText;
			if (heading) {
				currentBank = normalizeBankName(heading);
			}
			continue;
		}
		const pinName = stripPinFootnotes(rawPinName);
		if (!pinName) {
			continue;
		}
		const ioType = ioTypeIndex >= 0 ? trimCell(row[ioTypeIndex]) : '';
		const balls = ballText ? splitBallNumbers(ballText) : [''];
		for (const ball of balls) {
			ordinal++;
			rows.push({
				pinName,
				pinNumber: ball || String(ordinal),
				ioType,
				functions: [],
				muxValues: [],
				bank: currentBank,
			});
		}
	}
	return rows;
}

/** Parse an exported pinout workbook (Pin Characteristics + GPIO Multiplex sheets) into one table. */
export function parsePinoutWorkbook(workbook: XlsxWorkbook): PinmuxTable {
	const characteristicsSheet = workbook.sheets
		.map(sheet => ({
			sheet,
			found: findHeader(sheet.rows, match => match.pinName >= 0 && match.ball !== undefined),
		}))
		.find(candidate => candidate.found);
	const muxSheet = workbook.sheets
		.map(sheet => ({
			sheet,
			found: findHeader(sheet.rows, match => match.pinName >= 0 && match.functions.length > 0),
		}))
		.find(candidate => candidate.found);

	let rows: Array<PinmuxRow> = [];
	let functionHeaders: Array<string> = [];

	if (characteristicsSheet?.found) {
		const { rowIndex, match } = characteristicsSheet.found;
		rows = parseCharacteristicsSheet(characteristicsSheet.sheet, rowIndex, match);
	}

	if (muxSheet?.found) {
		const { rowIndex, match } = muxSheet.found;
		functionHeaders = match.functions.map(column => column.header);
		const muxRows = parseMuxSheet(muxSheet.sheet, rowIndex, match);
		const rowsByKey = new Map<string, PinmuxRow>();
		for (const row of rows) {
			const key = pinMatchKey(row.pinName);
			if (!rowsByKey.has(key)) {
				rowsByKey.set(key, row);
			}
		}
		for (const muxRow of muxRows) {
			const key = pinMatchKey(muxRow.pinName);
			const target = rowsByKey.get(key);
			if (target) {
				target.muxValues = [...muxRow.muxValues];
				target.functions = [...new Set(muxRow.muxValues.filter(Boolean))];
				if (!target.ioType) {
					target.ioType = muxRow.ioType;
				}
				if (!target.bank && muxRow.bank) {
					target.bank = muxRow.bank;
				}
				continue;
			}
			const row: PinmuxRow = {
				pinName: muxRow.pinName,
				pinNumber: '',
				ioType: muxRow.ioType,
				functions: [...new Set(muxRow.muxValues.filter(Boolean))],
				muxValues: [...muxRow.muxValues],
				bank: muxRow.bank,
			};
			rows.push(row);
			rowsByKey.set(key, row);
		}
	}
	else if (!characteristicsSheet?.found) {
		const fallback = workbook.sheets
			.map(sheet => ({
				sheet,
				found: findHeader(sheet.rows, match => match.pinName >= 0 && match.ioType !== undefined),
			}))
			.find(candidate => candidate.found);
		if (fallback?.found) {
			const { rowIndex, match } = fallback.found;
			rows = parseCharacteristicsSheet(fallback.sheet, rowIndex, match);
		}
	}

	if (rows.length === 0) {
		throw new Error('XLSX 中没有可用的引脚行。');
	}

	const finalRows = rows.map((row, index) => ({
		...row,
		pinNumber: row.pinNumber || String(index + 1),
		muxValues: functionHeaders.length > 0
			? functionHeaders.map((_, columnIndex) => row.muxValues[columnIndex] ?? '')
			: [],
	}));

	return {
		headers: ['Pin Name', 'PIN', 'IO Type', ...functionHeaders],
		functionHeaders,
		rows: finalRows,
	};
}

/** Read and parse a pinout XLSX workbook in one step. */
export async function parsePinmuxXlsx(data: XlsxBinaryInput): Promise<PinmuxTable> {
	return parsePinoutWorkbook(await readXlsxWorkbook(data));
}
