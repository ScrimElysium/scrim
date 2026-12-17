import { $$, nav } from '/common.js';
nav(); for (const el of $$('.origin')) el.textContent = location.origin;
