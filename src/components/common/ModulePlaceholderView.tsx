import React from "react";
import {
  Package,
  Layers,
  Truck,
  FileText,
  Building2,
  UserCheck,
  ArrowRight,
  Sparkles,
  CheckCircle2,
} from "lucide-react";
import { NavigationTab } from "../layout/Sidebar";

interface ModulePlaceholderViewProps {
  tab: NavigationTab;
  onNavigateToParties: () => void;
  onNavigateToDashboard: () => void;
}

const MODULE_DETAILS: Record<
  string,
  {
    title: string;
    description: string;
    icon: any;
    features: string[];
    linkedPartyData: string;
  }
> = {
  distribution: {
    title: "Distribution Management",
    description:
      "Hot mix asphalt batch dispatches, electronic delivery challans, site weighbridge receipts, and customer billing milestones.",
    icon: Package,
    features: [
      "Digital weighbridge integration (Tare, Gross & Net weights in MT)",
      "Delivery Challan (DC) generation with vehicle number & driver details",
      "Asphalt mix temperature logs at dispatch (150°C - 165°C compliance)",
      "Customer site receipt acknowledgment & instant invoice generation",
    ],
    linkedPartyData:
      "Uses Client / Customer Master from Party Directory for automated billing & destination sites.",
  },
  inventory: {
    title: "Inventory & Stockyard Management",
    description:
      "Raw material storage monitoring for bulk bitumen tanks, aggregate stockpile yards, bulk cement silos, and burner diesel storage.",
    icon: Layers,
    features: [
      "Bulk Bitumen tank levels (VG-30, VG-40, CRMB-55, Polymer Modified)",
      "Aggregate stockpile grading (40mm, 20mm, 10mm, 6mm, Washed Stone Dust)",
      "Diesel fuel storage levels with daily burner consumption logs",
      "Minimum reorder level alerts and procurement requisitions",
    ],
    linkedPartyData:
      "Directly linked with Quarry & Refinery Suppliers in the Party Directory for auto-replenishment.",
  },
  logistics: {
    title: "Logistics & Tipper Fleet Management",
    description:
      "Insulated tipper trucks, bitumen tankers, multi-axle dumpers, trip freights, diesel allowances, and driver trip slips.",
    icon: Truck,
    features: [
      "Insulated asphalt tipper haulage tracking to highway job sites",
      "Bitumen tanker turnaround time & refinery unloading slips",
      "Freight ledger calculation per Metric Tonne per Kilometer (MT/KM)",
      "Transporter billing reconciliation against delivery challans",
    ],
    linkedPartyData:
      "Synchronized with Transporter Accounts & Freight Ledgers in Party Management.",
  },
  orders: {
    title: "Custom Order Management",
    description:
      "Highway mix designs (Bituminous Concrete, Dense Bituminous Macadam, Wet Mix Macadam, Granular Sub-base) and tender orders.",
    icon: FileText,
    features: [
      "Client job mix formula (JMF) specification sheets (MORTH 5th Revision standards)",
      "Daily scheduled delivery quotas (e.g. 500 MT / day)",
      "Advance payment & credit approval milestone verification",
      "Work order tracking against client purchase orders (PO)",
    ],
    linkedPartyData:
      "Pulls credit limits, payment terms, and billing history from Customer Parties.",
  },
  production: {
    title: "Production & Asphalt Batching Management",
    description:
      "Hot Mix Plant batching schedules, pugmill mixing cycles, aggregate crusher output, and quality control (QC) lab test logs.",
    icon: Building2,
    features: [
      "Daily batching targets & pugmill recipe adjustments (Bitumen % binder content)",
      "Quarry primary/secondary jaw & cone crusher output reports",
      "QC Lab Test logging (Bitumen extraction, Marshall stability, Aggregate Impact Value)",
      "Plant downtime, burner efficiency, and maintenance scheduling",
    ],
    linkedPartyData:
      "Consumes raw materials from Supplier Parties and produces mix for Customer Parties.",
  },
  vendors: {
    title: "Vendor Contracts & Purchase Orders (PO)",
    description:
      "Supplier rate contracts for bitumen refineries, stone quarries, bulk cement suppliers, equipment spares, and fuel.",
    icon: UserCheck,
    features: [
      "Annual/Quarterly fixed-price supplier contracts (e.g. ₹/MT for 20mm basalt metal)",
      "Purchase Order (PO) creation with approval workflow",
      "Three-way matching (PO vs Goods Receipt Slip vs Supplier Bill)",
      "Supplier performance rating on delivery timeliness and aggregate quality",
    ],
    linkedPartyData:
      "Manages all Vendor/Supplier Master profiles and accounts ledger.",
  },
};

export function ModulePlaceholderView({
  tab,
  onNavigateToParties,
  onNavigateToDashboard,
}: ModulePlaceholderViewProps) {
  const details = MODULE_DETAILS[tab] || {
    title: "Operations Module",
    description:
      "This module is scheduled for implementation in the next iteration.",
    icon: Package,
    features: [],
    linkedPartyData: "",
  };

  const Icon = details.icon;

  return null;
}
