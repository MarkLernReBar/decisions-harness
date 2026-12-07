// The title of the stage a region is drawn in, so a region whose own title only repeats it can
// leave the repeat to the stage heading (StageSection provides it; RegionShell reads it).
import {createContext} from 'react';

export const StageTitle = createContext<string | null>(null);
