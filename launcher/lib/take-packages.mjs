/** For pack.sh: node lib/take-packages.mjs <from> <to> */
import { takePackages } from './packages.mjs'

takePackages(process.argv[2], process.argv[3])
