/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

import { createSymbolLayout, generateSymbolSource, SYMBOL_GRID } from '../src/pinmux.js';
import { parsePinmuxXlsx, readXlsxWorkbook } from '../src/xlsx.js';

async function referenceWorkbookBytes(): Promise<Uint8Array> {
	return readFile(new URL('../reference/V821-B2_PINOUT_BGA196_V0.12_Draft_Version.xlsx', import.meta.url));
}

test('XLSX reader extracts all worksheets from an OOXML workbook', async () => {
	const workbook = await readXlsxWorkbook(await referenceWorkbookBytes());
	assert.deepEqual(workbook.sheets.map(sheet => sheet.name), [
		'Revision History',
		'1 Pin Characteristics',
		'2 GPIO Multiplex Function',
		'3 Signal Description',
		'4 Pin Map',
		'Declaration',
	]);
	const characteristics = workbook.sheets[1];
	assert.match(characteristics.rows[0].join('|'), /Ball#\[1\].*Ball Name\[2\].*Type\[3\]/);
});

test('XLSX pinout workbook merges Pin Characteristics and GPIO Multiplex sheets', async () => {
	const table = await parsePinmuxXlsx(await referenceWorkbookBytes());
	assert.equal(table.rows.length, 196);
	assert.deepEqual(table.functionHeaders, Array.from({ length: 15 }, (_, index) => `Function${index}`));
	assert.equal(new Set(table.rows.map(row => row.pinNumber)).size, 196);

	const layout = createSymbolLayout(table);
	assert.deepEqual(layout.banks.map(bank => [bank.name, bank.rows.length]), [
		['SDRAM', 52],
		['PA', 14],
		['PC', 20],
		['PD', 25],
		['PL', 8],
		['GPADC', 1],
		['DCXO', 1],
		['USB', 3],
		['AUDIO CODEC', 7],
		['RF', 6],
		['PMU', 4],
		['POWER', 3],
		['GROUND', 51],
		['NC', 1],
	]);

	const pa0 = table.rows.find(row => row.pinNumber === 'K13');
	assert.ok(pa0);
	assert.equal(pa0.pinName, 'GPADC0-2/PA0');
	assert.equal(pa0.bank, 'PA');
	assert.equal(pa0.ioType, 'I/O');
	assert.equal(pa0.muxValues[0], 'I');
	assert.equal(pa0.muxValues[1], 'O');
	assert.equal(pa0.muxValues[2], 'CSI-SM-VS');
	assert.equal(pa0.muxValues[6], 'CLK-FANOUT0');
	assert.equal(pa0.muxValues[14], 'PA-EINT0');

	const pc16 = table.rows.find(row => row.pinNumber === 'F3');
	assert.ok(pc16);
	assert.equal(pc16.pinName, 'FEL/PC16');
	assert.equal(pc16.muxValues[4], 'PWM0-10');
	assert.equal(pc16.muxValues[14], 'PC-EINT16');

	const pl6 = table.rows.find(row => row.pinNumber === 'B2');
	assert.ok(pl6);
	assert.equal(pl6.pinName, 'TEST/PL6');
	assert.equal(pl6.bank, 'PL');
	assert.equal(pl6.muxValues[2], 'CSI-SM-VS');
	assert.equal(pl6.muxValues[14], 'PL-EINT6');

	const pd4 = table.rows.find(row => row.pinName === 'PD4');
	assert.ok(pd4);
	assert.equal(pd4.pinNumber, 'B12');
	assert.equal(pd4.muxValues[8], 'SPI1-MISO/DBI-SDI/DBI-TE/DBI-DCX');

	const groundRows = table.rows.filter(row => row.bank === 'GROUND');
	assert.equal(groundRows.length, 51);
	assert.ok(groundRows.every(row => row.pinName === 'GND' && row.ioType === 'G'));
	assert.equal(new Set(groundRows.map(row => row.pinNumber)).size, 51);
});

test('generated symbol from XLSX covers every ball and stays grid aligned', async () => {
	const table = await parsePinmuxXlsx(await referenceWorkbookBytes());
	const layout = createSymbolLayout(table);
	const source = generateSymbolSource(table, { name: 'V821' });
	assert.match(source, /V821\s+\|\s+196 pins/);
	assert.equal((source.match(/"type":"PIN"/g) ?? []).length, 196);
	assert.doesNotMatch(source, /\[8\]|\[1\]/);
	assert.match(source, /"electric":2/);
	assert.match(source, /"electric":0/);

	for (const bank of layout.banks) {
		assert.equal(Math.abs(bank.bodyX % SYMBOL_GRID), 0);
		assert.equal(Math.abs(bank.bodyWidth % SYMBOL_GRID), 0);
		assert.equal(Math.abs(bank.bodyHeight % SYMBOL_GRID), 0);
		for (const row of bank.rows) {
			assert.equal(Math.abs(row.y % SYMBOL_GRID), 0);
			assert.equal(Math.abs(row.pinX % SYMBOL_GRID), 0);
		}
	}
});

test('XLSX reader accepts cross-realm buffers, views and Blob inputs', async () => {
	const bytes = await referenceWorkbookBytes();
	const foreignBuffer = vm.runInNewContext('new Uint8Array(bytes).buffer', { bytes }) as ArrayBuffer;
	const foreignView = vm.runInNewContext('new Uint8Array(bytes)', { bytes }) as Uint8Array;
	assert.equal(foreignBuffer instanceof ArrayBuffer, false);
	assert.equal(foreignView instanceof Uint8Array, false);

	assert.equal((await parsePinmuxXlsx(foreignBuffer)).rows.length, 196);
	assert.equal((await parsePinmuxXlsx(foreignView)).rows.length, 196);
	assert.equal((await parsePinmuxXlsx(new Blob([bytes]))).rows.length, 196);
});
