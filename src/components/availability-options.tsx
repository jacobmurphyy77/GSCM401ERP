"use client";

import { pickupLocationsFor, type CatalogItem } from "@/src/lib/storefront";
import type { StorefrontModel } from "./use-storefront";

export function AvailabilityOptions({shop,lines,bag=false}:{shop:StorefrontModel;lines:{item:CatalogItem;quantity:number}[];bag?:boolean}) {
  const shortages=lines.filter(line=>{const available=shop.stockFor(line.item);return available===null||available<line.quantity;});
  if(!shortages.length)return null;
  const unconfirmed=shortages.some(line=>shop.stockFor(line.item)===null);
  const alternatives=shop.availabilityError?[]:pickupLocationsFor(lines,shop.allLocations,shop.stock).filter(location=>location.id!==shop.selectedLocation);
  function keepShopping(){
    shop.setDetail(null);shop.setCartOpen(false);
    requestAnimationFrame(()=>document.getElementById(lines.some(line=>line.item.item_type==='component')?'parts':'bikes')?.scrollIntoView({behavior:'smooth'}));
  }
  return <section className="stock-options" aria-label={bag?'Your bag pickup options':'Product pickup options'}>
    <h4>{unconfirmed?(shop.inventoryLoading?'Checking pickup availability':'Availability needs confirmation'):'Choose your pickup option'}</h4>
    <ul>{shortages.map(line=><li key={line.item.id}><strong>{line.item.name}</strong><span>{shop.availability(line.item,line.quantity)}</span></li>)}</ul>
    <p>{unconfirmed?(bag?'Your bag is saved. We’ll confirm stock before payment.':'Choose a pickup store or save this item to your bag. Stock will be confirmed before payment.'):'Choose a store with stock, keep shopping, or place a backorder. Backorders are paid orders; follow their progress in your account.'}</p>
    {alternatives.length>0&&<div className="stock-store-options"><p>{bag?'These stores have every item in your bag in the requested quantities:':'Available for pickup at:'}</p>{alternatives.map(location=><button type="button" key={location.id} onClick={()=>shop.setSelectedLocation(location.id)}>Pick up in {location.city}</button>)}{!bag&&shop.totals.units>0&&<small>Changing stores also changes the pickup store for your bag. Each item will be checked.</small>}</div>}
    {!unconfirmed&&!alternatives.length&&<p>No other pickup store currently has the full requested quantity.</p>}
    {unconfirmed&&shop.availabilityError&&shop.locations.length>1&&<div className="stock-store-options"><p>Choose a pickup store and check again:</p>{shop.locations.filter(location=>location.id!==shop.selectedLocation).map(location=><button type="button" key={location.id} onClick={()=>{shop.setSelectedLocation(location.id);void shop.refreshCatalog();}}>Check stock in {location.city}</button>)}</div>}
    <div className="stock-option-actions">{unconfirmed&&<button type="button" onClick={()=>void shop.refreshCatalog()}>Check availability again</button>}<button type="button" onClick={keepShopping}>Continue shopping</button></div>
  </section>;
}
