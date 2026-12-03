// The kit's additions for Opskrifter's »Tilføj opskrift« (RECIPES-12E): LinkField, QrCode, RecipeCard's »Ny« and the
// Sheet at the top. Last in the gallery, so the pieces above keep their places.
import {useState} from 'react';
import {Button} from '../Button';
import {LinkField} from '../Controls';
import {Sheet} from '../Modal';
import {QrCode} from '../QrCode';
import {RecipeCard} from '../Recipe';

const noop = () => undefined;

function LinkFields() {
  const [value, setValue] = useState('https://www.valdemarsro.dk/aeblekage/');
  const [empty, setEmpty] = useState('');
  return (
    <div className="flex w-[640px] flex-col gap-4" data-gallery="link-field">
      <div className="flex items-center gap-4">
        <LinkField label="Opskriftens link" placeholder="https://…" value={empty} onChange={setEmpty} />
        <Button variant="primaer" size={56} isDisabled>Tilføj</Button>
      </div>
      <div className="flex items-center gap-4">
        <LinkField label="Opskriftens link med tekst" placeholder="https://…" value={value} onChange={setValue} />
        <Button variant="primaer" size={56}>Tilføj</Button>
      </div>
    </div>
  );
}

function TopSheet() {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  return (
    <div className="flex gap-4">
      <Button variant="sekundaer" size={44} onPress={() => {
        setOpen(true);
      }}>Vis ark øverst</Button>
      <Sheet isOpen={open} onClose={() => {
        setOpen(false);
      }} title="Tilføj opskrift" id="kit-sheet-top" placement="top">
        <div className="flex items-center gap-4">
          <LinkField label="Opskriftens link" placeholder="https://…" value={value} onChange={setValue} />
          <Button variant="primaer" size={56} isDisabled={!value}>Tilføj</Button>
        </div>
      </Sheet>
    </div>
  );
}

export function AddGallery() {
  return (
    <section aria-label="Tilføj opskrift" className="flex flex-col gap-7">
      <LinkFields />
      <div className="flex gap-4" data-gallery="qr">
        <QrCode value="https://hjem.example.org/podvoice_static/frontend/assets/opskrifter-til-podview.shortcut"
          aria-label="QR-kode til genvejen" />
        <QrCode value="https://hjem.example.org/a.shortcut" size={120} aria-label="Lille QR-kode" />
      </div>
      <div className="grid w-[700px] grid-cols-3 gap-4" data-gallery="recipe-card-ny">
        <RecipeCard title="Æblekage" meta="8 stk. · 1 t i alt" publisher="Valdemarsro" badge="Ny" onPress={noop} />
        <RecipeCard title="Burgerboller" meta="15 stk. · 2–3 t hævning" publisher="Meyers" badge="Ny" active
          onPress={noop} />
        <RecipeCard title="Kylling i karry" meta="4 pers. · 45 min i alt" onPress={noop} />
      </div>
      <TopSheet />
    </section>
  );
}
