/// <reference lib="es2022.object" />
import {
  ArrowRightLeft, Binary, BookOpen, Box, Boxes, CloudUpload, Code2, FileCode2, FileCog, FileJson,
  FolderOpen, Gamepad2, GitCompareArrows, Globe2, History, Image, LayoutTemplate, LibraryBig,
  Link2, List, ListTree, Music, Network, Package, PackageCheck, PackagePlus, Palette, Pickaxe,
  Server, ServerCog, SlidersHorizontal, Sparkles, Spline, Sun, Users, type LucideIcon
} from 'lucide-react'

const bundledIcons: Record<string, LucideIcon> = {
  ArrowRightLeft, Binary, BookOpen, Box, Boxes, CloudUpload, Code2, FileCode2, FileCog, FileJson,
  FolderOpen, Gamepad2, GitCompareArrows, Globe2, History, Image, LayoutTemplate, LibraryBig,
  Link2, List, ListTree, Music, Network, Package, PackageCheck, PackagePlus, Palette, Pickaxe,
  Server, ServerCog, SlidersHorizontal, Sparkles, Spline, Sun, Users
}

export function featureNavigationIcon(name: string): LucideIcon | undefined {
  return Object.hasOwn(bundledIcons, name) ? bundledIcons[name] : undefined
}
