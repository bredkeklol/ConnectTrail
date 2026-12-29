type ArchivePhotoIdentity={id:string};

export function resolveArchiveCopyPhotos<T extends ArchivePhotoIdentity>(album:T[],existing:T[]|undefined):T[]{
  return album.length?album:(existing||[]);
}

export function resolveArchiveCopyCover<T extends ArchivePhotoIdentity>(preferred:(string|undefined)[],photos:T[]):string|undefined{
  return preferred.find(id=>Boolean(id)&&photos.some(photo=>photo.id===id))||photos[0]?.id;
}
