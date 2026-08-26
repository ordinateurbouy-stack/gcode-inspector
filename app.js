const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');
const resultsDiv = document.getElementById('results');
const stlOptions = document.getElementById('stl-options');
const infillRange = document.getElementById('infill-range');
const infillVal = document.getElementById('infill-val');
const fileTableBody = document.getElementById('file-table-body');

let processedFiles = [];

dropZone.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.style.borderColor = '#4ade80'; });
dropZone.addEventListener('dragleave', () => { dropZone.style.borderColor = '#38bdf8'; });

dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer.files.length > 0) handleFiles(e.dataTransfer.files);
});

fileInput.addEventListener('change', (e) => {
  if (e.target.files.length > 0) handleFiles(e.target.files);
});

infillRange.addEventListener('input', (e) => {
  infillVal.textContent = e.target.value;
  recalculateTotals();
});

async function handleFiles(files) {
  processedFiles = [];
  fileTableBody.innerHTML = '';
  let hasStl = false;

  const filePromises = Array.from(files).map(file => {
    const ext = file.name.split('.').pop().toLowerCase();
    if (ext === 'stl') hasStl = true;

    return new Promise((resolve) => {
      if (ext === 'gcode') parseGCode(file, resolve);
      else if (ext === 'stl') parseSTL(file, resolve);
      else resolve(null);
    });
  });

  const results = await Promise.all(filePromises);
  processedFiles = results.filter(r => r !== null);

  if (hasStl) stlOptions.classList.remove('hidden');
  else stlOptions.classList.add('hidden');

  document.getElementById('file-count').textContent = processedFiles.length;
  resultsDiv.classList.remove('hidden');
  recalculateTotals();
}

// --- PARSER G-CODE ---
function parseGCode(file, resolve) {
  const reader = new FileReader();
  reader.onload = function(e) {
    const lines = e.target.result.split('\n');
    let maxE = 0;
    let nozzleTempVal = 0;
    let bedTempVal = 0;
    let nozzleTempStr = 'Non définie';
    let bedTempStr = 'Non définie';
    const warnings = [];

    for (let line of lines) {
      line = line.trim();

      // Extraction température buse
      if (line.startsWith('M104') || line.startsWith('M109')) {
        const match = line.match(/S(\d+)/);
        if (match && nozzleTempVal === 0) {
          nozzleTempVal = parseInt(match[1]);
          nozzleTempStr = nozzleTempVal + ' °C';
        }
      }

      // Extraction température plateau
      if (line.startsWith('M140') || line.startsWith('M190')) {
        const match = line.match(/S(\d+)/);
        if (match && bedTempVal === 0) {
          bedTempVal = parseInt(match[1]);
          bedTempStr = bedTempVal + ' °C';
        }
      }

      // Extrusion (E)
      if (line.startsWith('G1') || line.startsWith('G0')) {
        const eMatch = line.match(/E([\d.]+)/);
        if (eMatch) {
          const eVal = parseFloat(eMatch[1]);
          if (eVal > maxE) maxE = eVal;
        }
      }
    }

    const radius = 1.75 / 2;
    const volumeMM3 = Math.PI * Math.pow(radius, 2) * maxE;
    const weightGrams = parseFloat((volumeMM3 * 1.24 / 1000).toFixed(2));

    if (nozzleTempVal > 0 && nozzleTempVal < 180) warnings.push("Chauffe buse basse (<180°C)");
    if (bedTempVal === 0) warnings.push("Plateau non chauffé");

    resolve({
      name: file.name,
      type: 'G-Code',
      nozzleTemp: nozzleTempStr,
      bedTemp: bedTempStr,
      weight: weightGrams,
      rawVolume: 0,
      warning: warnings.join(', ') || 'OK'
    });
  };
  reader.readAsText(file);
}

// --- PARSER STL ---
function parseSTL(file, resolve) {
  const reader = new FileReader();
  reader.onload = function(e) {
    const buffer = e.target.result;
    const dataView = new DataView(buffer);
    let isBinary = true;

    if (buffer.byteLength > 84) {
      const numTriangles = dataView.getUint32(80, true);
      if (84 + numTriangles * 50 !== buffer.byteLength) isBinary = false;
    }

    let totalVolume = 0;
    if (isBinary) {
      const numTriangles = dataView.getUint32(80, true);
      let offset = 84;
      for (let i = 0; i < numTriangles; i++) {
        offset += 12;
        const v1 = [dataView.getFloat32(offset, true), dataView.getFloat32(offset+4, true), dataView.getFloat32(offset+8, true)];
        const v2 = [dataView.getFloat32(offset+12, true), dataView.getFloat32(offset+16, true), dataView.getFloat32(offset+20, true)];
        const v3 = [dataView.getFloat32(offset+24, true), dataView.getFloat32(offset+28, true), dataView.getFloat32(offset+32, true)];
        offset += 38;
        totalVolume += signedVolumeOfTriangle(v1, v2, v3);
      }
    }

    const volumeCm3 = Math.abs(totalVolume) / 1000;
    resolve({
      name: file.name,
      type: 'STL',
      nozzleTemp: 'Via Slicer',
      bedTemp: 'Via Slicer',
      weight: 0,
      rawVolume: volumeCm3,
      warning: 'Estimation Infill'
    });
  };
  reader.readAsArrayBuffer(file);
}

function signedVolumeOfTriangle(p1, p2, p3) {
  return (
    p1[0] * p2[1] * p3[2] - p1[0] * p3[1] * p2[2] -
    p2[0] * p1[1] * p3[2] + p2[0] * p3[1] * p1[2] +
    p3[0] * p1[1] * p2[2] - p3[0] * p2[1] * p1[2]
  ) / 6.0;
}

function recalculateTotals() {
  fileTableBody.innerHTML = '';
  let totalWeightGrams = 0;
  const infillPercent = parseInt(infillRange.value) / 100;

  processedFiles.forEach(file => {
    let currentWeight = file.weight;

    if (file.type === 'STL') {
      const effectiveVolume = file.rawVolume * (0.2 + 0.8 * infillPercent);
      currentWeight = parseFloat((effectiveVolume * 1.24).toFixed(2));
    }

    totalWeightGrams += currentWeight;

    const row = document.createElement('tr');
    const isOk = file.warning === 'OK' || file.type === 'STL';
    row.innerHTML = `
      <td>${file.name}</td>
      <td><strong>${file.type}</strong></td>
      <td>${file.nozzleTemp}</td>
      <td>${file.bedTemp}</td>
      <td>~${currentWeight} g</td>
      <td class="${isOk ? 'table-ok' : 'table-warning'}">${file.warning}</td>
    `;
    fileTableBody.appendChild(row);
  });

  const spoolCost = parseFloat(document.getElementById('spool-cost').value) || 0;
  const materialCost = (totalWeightGrams / 1000) * spoolCost;
  const elecCost = processedFiles.length * 0.05;
  const totalCost = materialCost + elecCost;

  document.getElementById('total-weight').textContent = `~${totalWeightGrams.toFixed(1)} g`;
  document.getElementById('total-cost').textContent = `${totalCost.toFixed(2)} €`;
}

document.getElementById('spool-cost').addEventListener('input', recalculateTotals);
import { Analytics } from "@vercel/analytics/next"
