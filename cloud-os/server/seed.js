import fsp from 'node:fs/promises';
import path from 'node:path';

export const STARTER_DIRECTORIES = ['Desktop', 'Documents', 'Pictures', 'Music', 'Projects', 'Downloads'];

const WELCOME = `# Welcome to Cirrus

Cirrus is your private cloud computer. Your files live on your own server and open in any browser.

## A quick tour

- **Files** stores everything. Use the sidebar for quick folders, or drag files from your computer into the window.
- **Editor** opens text, Markdown, code files, and this note. Press **Ctrl/Cmd + S** to save.
- **Terminal** works on the same cloud files with friendly commands. Type \`help\` to see them.
- **Photos** and **Music** play your media from the cloud.
- **App Center** adds optional apps like Calculator and Paint.
- **Trash** keeps deleted items until you restore or remove them.
- Press **Ctrl/Cmd + K** anywhere on the desktop to search files and apps.
- Right-click the desktop or a file to see more actions.

## Good to know

- Downloads and uploads go straight between your browser and your server.
- Nothing is sent to a third party.
- Use Settings to change the wallpaper, accent colour, profile name, or password.

Enjoy your cloud!
`;

const READING_LIST = `# Reading list

- [MDN Web Docs](https://developer.mozilla.org/) — clear references for HTML, CSS, and JavaScript.
- [Node.js documentation](https://nodejs.org/docs/latest/api/) — the server runtime behind Cirrus.
- [The Twelve-Factor App](https://12factor.net/) — practical notes for apps that are easy to host.

Add your own links and notes here.
`;

const HELLO_JS = `// A tiny starter script. Run it locally with: node hello.js
const name = 'Cirrus';
console.log(\`Hello from \${name}! Your cloud is ready.\`);
`;

const AURORA_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" width="1200" height="800" role="img" aria-labelledby="title desc">
  <title id="title">Aurora over silent mountains</title>
  <desc id="desc">Green and violet ribbons of light above a dark mountain range and a still lake.</desc>
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#050918"/>
      <stop offset="0.42" stop-color="#101b3f"/>
      <stop offset="0.72" stop-color="#29305f"/>
      <stop offset="1" stop-color="#6d4a76"/>
    </linearGradient>
    <linearGradient id="ribbonA" x1="0" y1="0" x2="1" y2="0.35">
      <stop offset="0" stop-color="#59f7c8" stop-opacity="0"/>
      <stop offset="0.25" stop-color="#59f7c8" stop-opacity="0.85"/>
      <stop offset="0.6" stop-color="#5bb8ff" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#c38bff" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="ribbonB" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#a678ff" stop-opacity="0"/>
      <stop offset="0.4" stop-color="#d996ff" stop-opacity="0.65"/>
      <stop offset="0.72" stop-color="#6fe7dd" stop-opacity="0.6"/>
      <stop offset="1" stop-color="#6fe7dd" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="moonGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#fff3d6" stop-opacity="0.9"/>
      <stop offset="0.35" stop-color="#ffdca8" stop-opacity="0.28"/>
      <stop offset="1" stop-color="#ffdca8" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="mountainBack" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1a2450"/>
      <stop offset="1" stop-color="#0a1028"/>
    </linearGradient>
    <linearGradient id="mountainFront" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0b122b"/>
      <stop offset="1" stop-color="#050814"/>
    </linearGradient>
    <linearGradient id="lake" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#283565"/>
      <stop offset="0.5" stop-color="#121b3a"/>
      <stop offset="1" stop-color="#070b1b"/>
    </linearGradient>
    <linearGradient id="lakeGlow" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#64f2c8" stop-opacity="0"/>
      <stop offset="0.5" stop-color="#7fd9ff" stop-opacity="0.32"/>
      <stop offset="1" stop-color="#d18cff" stop-opacity="0"/>
    </linearGradient>
    <filter id="soft" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="26"/>
    </filter>
    <filter id="softer" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="46"/>
    </filter>
    <filter id="grain">
      <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch" result="noise"/>
      <feColorMatrix type="saturate" values="0" in="noise" result="gray"/>
      <feComponentTransfer in="gray" result="faint">
        <feFuncA type="linear" slope="0.055"/>
      </feComponentTransfer>
      <feBlend in="SourceGraphic" in2="faint" mode="overlay"/>
    </filter>
  </defs>

  <rect width="1200" height="800" fill="url(#sky)"/>

  <g fill="#ffffff">
    <circle cx="86" cy="74" r="1.6" opacity="0.8"/>
    <circle cx="182" cy="142" r="1.1" opacity="0.55"/>
    <circle cx="264" cy="62" r="1.9" opacity="0.85"/>
    <circle cx="356" cy="116" r="1" opacity="0.5"/>
    <circle cx="448" cy="48" r="1.4" opacity="0.75"/>
    <circle cx="552" cy="96" r="1.1" opacity="0.55"/>
    <circle cx="664" cy="58" r="1.8" opacity="0.8"/>
    <circle cx="742" cy="132" r="1.2" opacity="0.5"/>
    <circle cx="836" cy="72" r="1.6" opacity="0.85"/>
    <circle cx="928" cy="150" r="1" opacity="0.5"/>
    <circle cx="1022" cy="52" r="1.8" opacity="0.8"/>
    <circle cx="1104" cy="128" r="1.2" opacity="0.55"/>
    <circle cx="1160" cy="74" r="1.5" opacity="0.7"/>
    <circle cx="134" cy="226" r="1" opacity="0.4"/>
    <circle cx="312" cy="218" r="1.2" opacity="0.45"/>
    <circle cx="596" cy="192" r="1" opacity="0.5"/>
    <circle cx="788" cy="230" r="1.3" opacity="0.4"/>
    <circle cx="936" cy="246" r="1" opacity="0.35"/>
    <circle cx="1082" cy="212" r="1.2" opacity="0.45"/>
  </g>

  <g filter="url(#softer)">
    <path d="M-60 300 C 160 110, 350 150, 520 260 S 840 360, 1010 190 S 1240 150, 1300 230 L 1300 380 L -60 400 Z" fill="url(#ribbonA)" opacity="0.75"/>
    <path d="M40 420 C 190 250, 380 220, 540 330 S 800 440, 980 320 S 1180 320, 1260 380 L 1260 470 C 1050 430, 880 470, 710 430 S 360 430, 120 500 Z" fill="url(#ribbonB)" opacity="0.55"/>
  </g>

  <g filter="url(#soft)" fill="none" stroke-linecap="round">
    <path d="M60 330 C 240 170, 410 190, 560 280 S 860 360, 1030 220" stroke="url(#ribbonA)" stroke-width="34" opacity="0.45"/>
    <path d="M120 380 C 270 270, 430 260, 590 340 S 840 420, 1010 320" stroke="url(#ribbonB)" stroke-width="24" opacity="0.4"/>
    <path d="M300 120 C 420 200, 500 260, 640 280" stroke="#7cf7d9" stroke-width="10" opacity="0.28"/>
  </g>

  <circle cx="966" cy="128" r="92" fill="url(#moonGlow)"/>
  <circle cx="966" cy="128" r="24" fill="#fff4df"/>
  <circle cx="958" cy="122" r="5" fill="#f3dfc0" opacity="0.55"/>
  <circle cx="974" cy="136" r="3.4" fill="#f3dfc0" opacity="0.5"/>

  <path d="M0 544 L96 462 L154 500 L250 402 L332 490 L414 430 L506 520 L598 456 L688 512 L792 426 L878 502 L964 448 L1052 520 L1132 470 L1200 512 L1200 640 L0 640 Z" fill="url(#mountainBack)" opacity="0.92"/>
  <path d="M250 402 L286 456 L258 446 L244 470 L228 452 Z" fill="#9fb7ff" opacity="0.32"/>
  <path d="M792 426 L832 478 L802 468 L786 492 L768 472 Z" fill="#9fb7ff" opacity="0.28"/>
  <path d="M0 584 L88 540 L184 574 L286 498 L370 566 L462 520 L566 596 L676 528 L770 590 L880 512 L970 580 L1080 534 L1200 592 L1200 680 L0 680 Z" fill="url(#mountainFront)"/>

  <rect y="632" width="1200" height="168" fill="url(#lake)"/>
  <rect y="644" width="1200" height="52" fill="url(#lakeGlow)" filter="url(#soft)" opacity="0.75"/>
  <g stroke-linecap="round" fill="none" opacity="0.4">
    <path d="M330 676 H 560" stroke="#76e9d0" stroke-width="2"/>
    <path d="M690 700 H 930" stroke="#a896ff" stroke-width="2"/>
    <path d="M140 722 H 330" stroke="#8bd3ff" stroke-width="1.5" opacity="0.6"/>
    <path d="M860 742 H 1110" stroke="#76e9d0" stroke-width="1.5" opacity="0.45"/>
    <path d="M440 762 H 600" stroke="#c79cff" stroke-width="1.5" opacity="0.4"/>
  </g>
  <g fill="#050814" opacity="0.82">
    <path d="M0 664 L46 620 L84 650 L138 604 L190 654 L226 632 L276 672 L0 690 Z"/>
    <path d="M885 672 L940 630 L990 660 L1050 616 L1104 660 L1150 636 L1200 666 L1200 690 L860 690 Z"/>
  </g>
  <g fill="#04060f">
    <path d="M88 640 L102 552 L114 594 L124 528 L140 640 Z"/>
    <path d="M158 640 L170 580 L180 610 L192 564 L204 640 Z"/>
    <path d="M1022 640 L1038 562 L1050 604 L1062 544 L1076 640 Z"/>
    <path d="M1094 640 L1104 594 L1114 616 L1124 586 L1138 640 Z"/>
  </g>

  <rect width="1200" height="800" fill="transparent" filter="url(#grain)" opacity="0.55"/>
  <rect x="48" y="44" width="1104" height="712" rx="28" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="1.5"/>
</svg>
`;

const STARTER_FILES = [
  ['Desktop/Welcome.md', WELCOME],
  ['Documents/Reading list.md', READING_LIST],
  ['Projects/hello.js', HELLO_JS],
  ['Pictures/aurora.svg', AURORA_SVG],
];

export async function seedStarterFiles(filesRoot) {
  for (const dir of STARTER_DIRECTORIES) {
    await fsp.mkdir(path.join(filesRoot, dir), { recursive: true });
  }
  for (const [relativePath, content] of STARTER_FILES) {
    const target = path.join(filesRoot, ...relativePath.split('/'));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    try {
      await fsp.writeFile(target, content, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}
