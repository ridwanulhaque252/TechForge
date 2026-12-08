// TechForge v34.1 - Tailwind build config (mirrors the inline config the old CDN version used).
module.exports = {
  content: ['./build/content.html', './tools/safelist.txt'],
  darkMode: 'class',
  theme: { extend: { colors: { brand: {
    black: '#0d1117', darkBg: '#161b22', cardDark: '#21262d', borderDark: '#30363d',
    electricBlue: '#2563eb', cyanBlue: '#06b6d4', mintGreen: '#10b981', gasolineGreen: '#059669',
    lavaRed: '#ef4444', purplePink: '#a855f7', accentOrange: '#f97316' } } } },
};
