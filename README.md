# DockMCP 🧬

**MCP server for molecular docking workflows with AutoDock Vina.**

DockMCP gives LLMs (Claude, etc.) the ability to fetch protein structures, retrieve ligand molecules, prepare files, and run docking simulations — all through the Model Context Protocol.

## Current Status: Milestone 1 (M1) ✅

### Available Tools

| Tool | Description |
|------|-------------|
| `fetch_protein` | Download protein structures (PDB) from RCSB PDB |
| `fetch_ligand` | Download ligand structures (SDF) from PubChem |

### Roadmap

- **M1** ✅ Fetch tools (RCSB + PubChem)
- **M2** 🔲 File preparation (MGLTools: PDB/SDF → PDBQT)
- **M3** 🔲 AutoDock Vina docking + results parsing

## Quick Start

### 1. Build

```bash
npm install
npm run build
```

### 2. Configure Claude Desktop

Add to `%APPDATA%\Claude\claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "dockmcp": {
      "command": "node",
      "args": ["C:\\Users\\ASUS\\Desktop\\DockMCP\\dist\\index.js"]
    }
  }
}
```

### 3. Use in Claude

Ask Claude:
> "Fetch the protein structure for COX-2 (PDB ID: 1CX2)"

> "Download celecoxib from PubChem for docking"

## Project Structure

```
DockMCP/
├── src/
│   ├── index.ts              # Entry point — server setup & transport
│   ├── constants.ts           # API URLs, paths, config
│   ├── types.ts               # TypeScript interfaces
│   ├── utils.ts               # Logging, file I/O, HTTP fetch
│   ├── system_prompt.ts       # Chemistry context for the LLM
│   ├── services/
│   │   ├── protein.ts         # RCSB PDB API client
│   │   └── ligand.ts          # PubChem PUG REST API client
│   └── tools/
│       ├── fetch_protein.ts   # MCP tool: fetch_protein
│       └── fetch_ligand.ts    # MCP tool: fetch_ligand
├── package.json
├── tsconfig.json
└── README.md
```

## File Storage

All downloaded files are stored in `~/.dockmcp/workspace/`:

```
~/.dockmcp/workspace/
├── proteins/    # PDB files from RCSB
├── ligands/     # SDF files from PubChem
├── prepped/     # PDBQT files (M2)
└── results/     # Docking output (M3)
```

## License

MIT
